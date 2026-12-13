import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import {download} from '../lib/download.js';

const BODY = Buffer.alloc(64 * 1024, 7);
let server;
let base;

before(async () => {
    server = http.createServer((req, res) => {
        switch (req.url) {
            case '/photo.jpg':
                res.writeHead(200, {'content-type': 'image/jpeg', 'content-length': BODY.length});
                res.end(BODY);
                break;
            case '/missing.jpg':
                res.writeHead(404, {'content-type': 'image/jpeg'});
                res.end('nope');
                break;
            case '/error.jpg':
                res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
                res.end('<html>error</html>');
                break;
            case '/gone.jpg':
                res.writeHead(302, {location: '/images/photo_unavailable.png'});
                res.end();
                break;
            case '/images/photo_unavailable.png':
                res.writeHead(200, {'content-type': 'image/png'});
                res.end('png');
                break;
            case '/truncated.jpg':
                res.writeHead(200, {'content-type': 'image/jpeg', 'content-length': BODY.length});
                res.write(BODY.subarray(0, 1000), () => res.destroy());
                break;
        }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function tmpDir() {
    return fs.promises.mkdtemp(path.join(os.tmpdir(), 'flickr-backup-test-'));
}

const mtime = new Date(2014, 6, 12, 18, 30, 5);

test('downloads into the final name with the taken time as mtime', async () => {
    const dir = await tmpDir();
    const file = await download(`${base}/photo.jpg`, {dir: path.join(dir, '2014'), name: () => 'a_1.jpg', mtime});
    assert.equal(file, path.join(dir, '2014', 'a_1.jpg'));
    assert.deepEqual(await fs.promises.readFile(file), BODY);
    assert.equal((await fs.promises.stat(file)).mtime.getTime(), mtime.getTime());
    assert.deepEqual(await fs.promises.readdir(path.join(dir, '2014')), ['a_1.jpg']);
});

for (const [url, message] of [
    ['/missing.jpg', /HTTP 404/],
    ['/error.jpg', /HTML page/],
    ['/gone.jpg', /placeholder/],
    ['/truncated.jpg', /./]
]) {
    test(`leaves no file behind on ${url}`, async () => {
        const dir = await tmpDir();
        await assert.rejects(download(`${base}${url}`, {dir, name: () => 'a_1.jpg', mtime}), message);
        assert.deepEqual(await fs.promises.readdir(dir), []);
    });
}
