import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {idFromFileName} from './naming.js';

export const META_DIR_NAME = '_flickr';

// Finds already downloaded photos by the id in the file name. Skips service
// folders: `_flickr`, Synology's `@eaDir`, dot files and unfinished `.part` files.
export async function scanBackup(root) {
    const found = new Map();
    async function walk(dir) {
        let entries;
        try {
            entries = await fs.promises.readdir(dir, {withFileTypes: true});
        } catch (err) {
            if (err.code === 'ENOENT') {
                return;
            }
            throw err;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name.startsWith('@') || entry.name === META_DIR_NAME ||
                entry.name.endsWith('.part')) {
                continue;
            }
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(full);
                continue;
            }
            const id = idFromFileName(entry.name);
            if (id) {
                found.set(id, path.relative(root, full));
            }
        }
    }
    await walk(root);
    return found;
}

// Moves a downloaded file within the backup (album renamed or moved on Flickr) and
// drops the folders this leaves empty. Never overwrites: returns false instead.
export async function moveFile(root, from, to) {
    const target = path.join(root, to);
    if (fs.existsSync(target)) {
        return false;
    }
    await fs.promises.mkdir(path.dirname(target), {recursive: true});
    await fs.promises.rename(path.join(root, from), target);
    for (let dir = path.dirname(path.join(root, from)); dir !== root; dir = path.dirname(dir)) {
        const entries = (await fs.promises.readdir(dir)).filter((name) => name !== '@eaDir' && name !== '.DS_Store');
        if (entries.length) {
            break;
        }
        await fs.promises.rm(dir, {recursive: true});
    }
    return true;
}

async function writeAtomic(file, content) {
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, content);
    await fs.promises.rename(tmp, file);
}

export async function readJsonl(file) {
    const records = new Map();
    let content;
    try {
        content = await fs.promises.readFile(file, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') {
            return records;
        }
        throw err;
    }
    for (const line of content.split('\n')) {
        if (line.trim()) {
            const record = JSON.parse(line);
            records.set(record.id, record);
        }
    }
    return records;
}

export async function writeJsonl(file, records) {
    await writeAtomic(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
}

export async function writeJson(file, data) {
    await writeAtomic(file, JSON.stringify(data, null, 2) + '\n');
}

// Keeps records of things that disappeared from Flickr and marks them, so the
// metadata of every downloaded file survives deletions on Flickr.
export function mergeRecords(previous, current, now) {
    const merged = new Map(current.map((record) => [record.id, record]));
    for (const [id, record] of previous) {
        if (!merged.has(id)) {
            merged.set(id, {...record, goneFromFlickr: record.goneFromFlickr || now});
        }
    }
    return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', {numeric: true}));
}

function isAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code === 'EPERM';
    }
}

// The lock names the host too: a recreated container starts pids over, and a stale lock
// could name a live process of the new one (seen: "another backup is running (pid 61)").
export async function acquireLock(file) {
    const owner = `${os.hostname()} ${process.pid}`;
    try {
        await fs.promises.writeFile(file, owner, {flag: 'wx'});
    } catch (err) {
        if (err.code !== 'EEXIST') {
            throw err;
        }
        const [host, pidText] = (await fs.promises.readFile(file, 'utf8')).trim().split(' ');
        const pid = Number(pidText);
        if (host === os.hostname() && pid && pid !== process.pid && isAlive(pid)) {
            throw new Error(`another backup is running (pid ${pid}, lock ${file})`);
        }
        await fs.promises.writeFile(file, owner);
    }
    return () => fs.promises.rm(file, {force: true});
}
