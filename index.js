import * as path from 'path';
import * as fs from 'fs';
import {fileURLToPath} from 'url';
import {
    UnavailableError, createClient, createLinkSource, listAlbums, listCollections, listPhotos, listRawTags,
    listVideoCopies
} from './lib/flickr.js';
import {download} from './lib/download.js';
import {planLayout} from './lib/layout.js';
import {chooseExt, fileName, takenDate} from './lib/naming.js';
import {
    META_DIR_NAME, acquireLock, mergeRecords, moveFile, readJsonl, scanBackup, writeJson, writeJsonl
} from './lib/store.js';
import {Throttle} from './lib/throttle.js';
import {log, mapPool, sleep} from './lib/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SECRETS_PATH = process.env.SECRETS_PATH || path.resolve(__dirname, 'secrets.json');
// No default: a forgotten variable must not pour the whole library into the working directory.
const BACKUP_DIR = process.env.BACKUP_DIR && path.resolve(process.env.BACKUP_DIR);
const META_DIR = BACKUP_DIR && path.join(BACKUP_DIR, META_DIR_NAME);
const NO_ALBUM_DIR = process.env.NO_ALBUM_DIR || 'No album';
const DRY_RUN = Boolean(process.env.DRY_RUN);
const LIMIT = Number(process.env.LIMIT) || Infinity;
const CONCURRENCY = Number(process.env.CONCURRENCY) || 4;
// Flickr's CDN lets one IP download about 1000–1150 originals an hour and answers 429
// above that (a burst got a 30-minute block), so downloads are paced just under it.
const DOWNLOADS_PER_MINUTE = Number(process.env.DOWNLOADS_PER_MINUTE) || 18;
// A long run saves metadata periodically, so a photo library can pick up new files mid-run.
const SAVE_EVERY = 10 * 60_000;

async function fetchFile(photo, folder, getUrl, {throttle}) {
    for (let failures = 0; ;) {
        await throttle.acquire();
        try {
            const file = await download(await getUrl(), {
                dir: path.join(BACKUP_DIR, folder),
                name: (res) => fileName(photo, chooseExt(photo, res)),
                mtime: takenDate(photo)
            });
            throttle.succeeded();
            return path.relative(BACKUP_DIR, file);
        } catch (err) {
            if (err.status === 429) {
                throttle.rateLimited();
                if (throttle.gaveUp) {
                    throw err;
                }
                continue; // waiting out the limit is not a failed attempt
            }
            // A missing file does not appear on a retry.
            if (err instanceof UnavailableError || err.status === 404 || ++failures >= 3) {
                throw err;
            }
            log(`retry ${failures}/2 in ${failures * 2}s: download ${photo.id} — ${err.message}`);
            await sleep(failures * 2000);
        }
    }
}

// Returns the file and, when the original is lost on Flickr, the label of the copy saved instead.
async function backupPhoto(photo, folder, context) {
    try {
        return {file: await fetchFile(photo, folder, () => context.originalUrl(photo), context)};
    } catch (err) {
        if (!(err.status === 404 && photo.media === 'video')) {
            throw err;
        }
        for (const copy of await listVideoCopies(context.call, photo)) {
            try {
                return {file: await fetchFile(photo, folder, async () => copy.source, context), savedSize: copy.label};
            } catch (copyErr) {
                if (copyErr.status !== 404) {
                    throw copyErr;
                }
            }
        }
        throw new UnavailableError('the original and every copy of the video are missing on Flickr');
    }
}

// Files already on disk follow their photo when its album is renamed or moved on Flickr.
function planMoves(photos, onDisk, folderOf) {
    const moves = [];
    for (const photo of photos) {
        const current = onDisk.get(photo.id);
        if (current) {
            const wanted = path.join(folderOf(photo), fileName(photo, path.extname(current).slice(1)));
            if (wanted !== current) {
                moves.push({photo, from: current, to: wanted});
            }
        }
    }
    return moves;
}

async function readJsonList(file) {
    try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch (err) {
        if (err.code === 'ENOENT') {
            return [];
        }
        throw err;
    }
}

async function saveMetadata({photos, albums, albumDirs, collections, rawTags, onDisk, savedSizes, now}) {
    const albumsOf = new Map();
    for (const album of albums) {
        for (const id of album.photos) {
            albumsOf.set(id, [...(albumsOf.get(id) || []), album.id]);
        }
    }
    const photosFile = path.join(META_DIR, 'photos.jsonl');
    const previous = await readJsonl(photosFile);
    const current = photos.map((photo) => {
        // Remembered across runs: the file is not downloaded again, so this is the only trace.
        const savedSize = savedSizes.get(photo.id) || previous.get(photo.id)?.savedSize;
        return {
            ...photo,
            tagsRaw: photo.tags ? photo.tags.split(' ').map((tag) => rawTags.get(tag) || tag) : [],
            albums: albumsOf.get(photo.id) || [],
            file: onDisk.get(photo.id) || null,
            ...(savedSize && {savedSize})
        };
    });
    await writeJsonl(photosFile, mergeRecords(previous, current, now));

    const albumsFile = path.join(META_DIR, 'albums.json');
    const previousAlbums = new Map((await readJsonList(albumsFile)).map((album) => [album.id, album]));
    const withFolders = albums.map((album) => ({...album, folder: albumDirs.get(album.id)}));
    await writeJson(albumsFile, mergeRecords(previousAlbums, withFolders, now));
    await writeJson(path.join(META_DIR, 'collections.json'), collections);
}

async function run(call) {
    const startedAt = new Date().toISOString();
    const {user} = await call('flickr.test.login');
    const {person} = await call('flickr.people.getInfo', {user_id: user.id});
    const flickrCount = Number(person.photos.count._content);
    const photos = await listPhotos(call);
    const albums = await listAlbums(call, user.id, CONCURRENCY);
    const collections = await listCollections(call, user.id);
    const rawTags = await listRawTags(call);
    const {folderOf, albumDirs} = planLayout({albums, collections, noAlbumDir: NO_ALBUM_DIR});
    const onDisk = await scanBackup(BACKUP_DIR);
    const moves = planMoves(photos, onDisk, folderOf);
    const todo = photos.filter((photo) => !onDisk.has(photo.id));
    log(`${user.username._content}: ${flickrCount} on Flickr, ${photos.length} listed, ${albums.length} albums;`,
        `${onDisk.size} on disk, ${moves.length} to move, ${todo.length} to download`);
    // The profile counter may include photos no API method returns (seen: 8182 vs 8179),
    // so a mismatch is only reported. Lost pages are caught by listPhotos itself.
    if (photos.length !== flickrCount) {
        log(`WARNING: the profile counter says ${flickrCount}, the photostream has ${photos.length}`);
    }
    if (DRY_RUN) {
        for (const {from, to} of moves.slice(0, 5)) {
            log(`would move ${from} → ${to}`);
        }
        return 0;
    }

    let moved = 0;
    for (const {photo, from, to} of moves) {
        if (await moveFile(BACKUP_DIR, from, to)) {
            onDisk.set(photo.id, to);
            moved++;
        } else {
            log(`NOT MOVED ${from}: ${to} already exists`);
        }
    }
    // Saved now as well, so an interrupted download still leaves current metadata.
    const savedSizes = new Map();
    const metadata = {photos, albums, albumDirs, collections, rawTags, onDisk, savedSizes};
    await saveMetadata({...metadata, now: startedAt});

    const batch = todo.slice(0, LIMIT);
    const failed = [];
    const unavailable = [];
    const context = {
        call,
        originalUrl: createLinkSource(call, photos),
        throttle: new Throttle({perMinute: DOWNLOADS_PER_MINUTE})
    };
    let done = 0;
    let lastSave = Date.now();
    let saving = null;
    await mapPool(batch, CONCURRENCY, async (photo) => {
        if (context.throttle.gaveUp) {
            return; // stays missing, the next run continues
        }
        try {
            const {file, savedSize} = await backupPhoto(photo, folderOf(photo), context);
            onDisk.set(photo.id, file);
            if (savedSize) {
                savedSizes.set(photo.id, savedSize);
                log(`ORIGINAL LOST ON FLICKR ${photo.id}, saved the ${savedSize} copy`);
            }
            log(`[${++done}/${batch.length}] ${file}`);
        } catch (err) {
            const broken = err instanceof UnavailableError;
            (broken ? unavailable : failed).push(photo.id);
            log(`${broken ? 'UNAVAILABLE ON FLICKR' : 'FAILED'} ${photo.id} "${photo.title}": ${err.message}`);
        }
        if (!saving && Date.now() - lastSave > SAVE_EVERY) {
            lastSave = Date.now();
            saving = saveMetadata({...metadata, now: startedAt})
                .catch((err) => log(`metadata not saved: ${err.message}`))
                .finally(() => {
                    saving = null;
                });
        }
    });
    await saving;

    const finishedAt = new Date().toISOString();
    await saveMetadata({...metadata, now: finishedAt});
    const missing = photos.filter((photo) => !onDisk.has(photo.id) && !unavailable.includes(photo.id)).length;
    const summary = {
        startedAt, finishedAt, user: user.username._content, flickrCount, listed: photos.length,
        albums: albums.length, moved, downloaded: done, failed, unavailable, lowQuality: [...savedSizes.keys()],
        missing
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
    // A stopped run must not leave its lock behind.
    process.once('SIGTERM', () => releaseLock().finally(() => process.exit(143)));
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
