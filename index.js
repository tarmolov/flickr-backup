import * as path from 'path';
import * as fs from 'fs';
import {fileURLToPath} from 'url';
import {UnavailableError, createClient, getOriginalUrl, listAlbums, listPhotos} from './lib/flickr.js';
import {download} from './lib/download.js';
import {chooseExt, fileName, takenDate, yearOf} from './lib/naming.js';
import {META_DIR_NAME, acquireLock, mergeRecords, readJsonl, scanBackup, writeJson, writeJsonl} from './lib/store.js';
import {log, mapPool, retry} from './lib/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SECRETS_PATH = process.env.SECRETS_PATH || path.resolve(__dirname, 'secrets.json');
// No default: a forgotten variable must not pour the whole library into the working directory.
const BACKUP_DIR = process.env.BACKUP_DIR && path.resolve(process.env.BACKUP_DIR);
const META_DIR = BACKUP_DIR && path.join(BACKUP_DIR, META_DIR_NAME);
const DRY_RUN = Boolean(process.env.DRY_RUN);
const LIMIT = Number(process.env.LIMIT) || Infinity;
const CONCURRENCY = Number(process.env.CONCURRENCY) || 4;

async function backupPhoto(call, photo) {
    const url = await getOriginalUrl(call, photo);
    const file = await retry(() => download(url, {
        dir: path.join(BACKUP_DIR, yearOf(photo)),
        name: (res) => fileName(photo, chooseExt(photo, res)),
        mtime: takenDate(photo)
    }), {attempts: 3, label: `download ${photo.id}`});
    return path.relative(BACKUP_DIR, file);
}

async function saveMetadata(photos, albums, onDisk, now) {
    const albumsOf = new Map();
    for (const album of albums) {
        for (const id of album.photos) {
            albumsOf.set(id, [...(albumsOf.get(id) || []), album.id]);
        }
    }
    const photosFile = path.join(META_DIR, 'photos.jsonl');
    const current = photos.map((photo) => ({...photo, albums: albumsOf.get(photo.id) || [], file: onDisk.get(photo.id) || null}));
    await writeJsonl(photosFile, mergeRecords(await readJsonl(photosFile), current, now));

    const albumsFile = path.join(META_DIR, 'albums.json');
    let previousAlbums = [];
    try {
        previousAlbums = JSON.parse(await fs.promises.readFile(albumsFile, 'utf8'));
    } catch (err) {
        if (err.code !== 'ENOENT') {
            throw err;
        }
    }
    const previous = new Map(previousAlbums.map((album) => [album.id, album]));
    await writeJson(albumsFile, mergeRecords(previous, albums, now));
}

async function run(call) {
    const startedAt = new Date().toISOString();
    const {user} = await call('flickr.test.login');
    const {person} = await call('flickr.people.getInfo', {user_id: user.id});
    const flickrCount = Number(person.photos.count._content);
    const photos = await listPhotos(call);
    const albums = await listAlbums(call, user.id, CONCURRENCY);
    const onDisk = await scanBackup(BACKUP_DIR);
    const todo = photos.filter((photo) => !onDisk.has(photo.id));
    log(`${user.username._content}: ${flickrCount} on Flickr, ${photos.length} listed, ${albums.length} albums;`,
        `${onDisk.size} on disk, ${todo.length} to download`);
    // The profile counter may include photos no API method returns (seen: 8182 vs 8179),
    // so a mismatch is only reported. Lost pages are caught by listPhotos itself.
    if (photos.length !== flickrCount) {
        log(`WARNING: the profile counter says ${flickrCount}, the photostream has ${photos.length}`);
    }
    if (DRY_RUN) {
        return 0;
    }

    const batch = todo.slice(0, LIMIT);
    const failed = [];
    const unavailable = [];
    let done = 0;
    await mapPool(batch, CONCURRENCY, async (photo) => {
        try {
            onDisk.set(photo.id, await backupPhoto(call, photo));
            log(`[${++done}/${batch.length}] ${onDisk.get(photo.id)}`);
        } catch (err) {
            const broken = err instanceof UnavailableError;
            (broken ? unavailable : failed).push(photo.id);
            log(`${broken ? 'UNAVAILABLE ON FLICKR' : 'FAILED'} ${photo.id} "${photo.title}": ${err.message}`);
        }
    });

    const finishedAt = new Date().toISOString();
    await saveMetadata(photos, albums, onDisk, finishedAt);
    const missing = photos.filter((photo) => !onDisk.has(photo.id) && !unavailable.includes(photo.id)).length;
    const summary = {
        startedAt, finishedAt, user: user.username._content, flickrCount, listed: photos.length,
        albums: albums.length, downloaded: done, failed, unavailable, missing
    };
    await writeJson(path.join(META_DIR, 'last-run.json'), summary);
    log(JSON.stringify(summary));
    // Failed downloads or photos still missing on disk (also after a LIMIT run) fail the run;
    // files that do not exist on Flickr are only reported.
    return !failed.length && !missing ? 0 : 1;
}

async function main() {
    if (!BACKUP_DIR) {
        throw new Error('set BACKUP_DIR to the backup folder');
    }
    const config = JSON.parse(await fs.promises.readFile(SECRETS_PATH, 'utf8'));
    const call = createClient(config.flickr);
    if (DRY_RUN) {
        return run(call);
    }
    await fs.promises.mkdir(META_DIR, {recursive: true});
    const releaseLock = await acquireLock(path.join(META_DIR, '.lock'));
    try {
        return await run(call);
    } finally {
        await releaseLock();
    }
}

main().then((code) => {
    process.exitCode = code;
}, (err) => {
    log(`ERROR: ${err.stack || err.message}`);
    process.exitCode = 1;
});
