import * as fs from 'fs';
import * as path from 'path';
import {Readable} from 'stream';
import {pipeline} from 'stream/promises';

export class DownloadError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

// Streams `url` into `dir/name(res)` atomically: the data goes to a `.part` file
// that is renamed only after the size is checked, so an interrupted or failed
// download never leaves a file that looks complete.
export async function download(url, {dir, name, mtime}) {
    const res = await fetch(url);
    const contentType = res.headers.get('content-type') || '';
    let problem = null;
    if (!res.ok) {
        problem = `HTTP ${res.status}`;
    } else if (/photo_unavailable/.test(res.url)) {
        problem = `placeholder instead of the file (${res.url})`;
    } else if (contentType.startsWith('text/html')) {
        problem = 'HTML page instead of the file';
    }
    if (problem) {
        await res.body?.cancel();
        throw new DownloadError(`${problem}: ${url.split('?')[0]}`, res.status);
    }

    const file = path.join(dir, name(res));
    const part = `${file}.${process.pid}.part`;
    await fs.promises.mkdir(dir, {recursive: true});
    try {
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
        const expected = Number(res.headers.get('content-length'));
        const {size} = await fs.promises.stat(part);
        if (expected && !res.headers.get('content-encoding') && size !== expected) {
            throw new Error(`got ${size} bytes instead of ${expected}: ${url.split('?')[0]}`);
        }
        await fs.promises.utimes(part, mtime, mtime);
        await fs.promises.rename(part, file);
    } catch (err) {
        await fs.promises.rm(part, {force: true});
        throw err;
    }
    return file;
}
