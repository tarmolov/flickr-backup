import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {acquireLock, mergeRecords, moveFile, readJsonl, scanBackup, writeJsonl} from '../lib/store.js';
import {retry} from '../lib/util.js';

async function tmpDir() {
    return fs.promises.mkdtemp(path.join(os.tmpdir(), 'flickr-backup-test-'));
}

async function touch(root, file) {
    await fs.promises.mkdir(path.dirname(path.join(root, file)), {recursive: true});
    await fs.promises.writeFile(path.join(root, file), '');
}

test('scanBackup finds photos by id and skips service files', async () => {
    const root = await tmpDir();
    for (const file of ['2014/Закат_1.jpg', '2015/2.mov', '2014/@eaDir/Закат_1.jpg/SYNOPHOTO_THUMB_3.jpg',
        '_flickr/photos.jsonl', '2016/b_4.jpg.123.part', '2016/.DS_Store']) {
        await touch(root, file);
    }
    assert.deepEqual(await scanBackup(root), new Map([['1', path.join('2014', 'Закат_1.jpg')], ['2', path.join('2015', '2.mov')]]));
    assert.deepEqual(await scanBackup(path.join(root, 'nope')), new Map());
});

test('moveFile moves, drops emptied folders and never overwrites', async () => {
    const root = await tmpDir();
    await touch(root, 'Old/Sub/a_1.jpg');
    await touch(root, 'Old/Sub/@eaDir/a_1.jpg/SYNOPHOTO_THUMB_M.jpg');
    await touch(root, 'Old/b_2.jpg');
    assert.equal(await moveFile(root, path.join('Old', 'Sub', 'a_1.jpg'), path.join('New', 'a_1.jpg')), true);
    assert.equal(fs.existsSync(path.join(root, 'New', 'a_1.jpg')), true);
    assert.equal(fs.existsSync(path.join(root, 'Old', 'Sub')), false);
    assert.equal(fs.existsSync(path.join(root, 'Old', 'b_2.jpg')), true);
    await touch(root, 'Other/b_2.jpg');
    assert.equal(await moveFile(root, path.join('Old', 'b_2.jpg'), path.join('Other', 'b_2.jpg')), false);
    assert.equal(fs.existsSync(path.join(root, 'Old', 'b_2.jpg')), true);
});

test('mergeRecords keeps and marks records gone from Flickr', () => {
    const previous = new Map([
        ['10', {id: '10', title: 'old'}],
        ['2', {id: '2', title: 'deleted'}],
        ['3', {id: '3', goneFromFlickr: 'earlier'}]
    ]);
    assert.deepEqual(mergeRecords(previous, [{id: '10', title: 'new'}], 'now'), [
        {id: '2', title: 'deleted', goneFromFlickr: 'now'},
        {id: '3', goneFromFlickr: 'earlier'},
        {id: '10', title: 'new'}
    ]);
});

test('jsonl round trip', async () => {
    const file = path.join(await tmpDir(), 'photos.jsonl');
    assert.deepEqual(await readJsonl(file), new Map());
    await writeJsonl(file, [{id: '1', title: 'a\nb'}, {id: '2'}]);
    assert.deepEqual(await readJsonl(file), new Map([['1', {id: '1', title: 'a\nb'}], ['2', {id: '2'}]]));
});

test('acquireLock refuses a live owner and takes over a dead or foreign one', async () => {
    const file = path.join(await tmpDir(), '.lock');
    await fs.promises.writeFile(file, `${os.hostname()} ${process.ppid}`);
    await assert.rejects(acquireLock(file), /another backup is running/);

    // a live pid of another host is a stale lock left by a recreated container
    await fs.promises.writeFile(file, `old-container ${process.ppid}`);
    await (await acquireLock(file))();

    await fs.promises.writeFile(file, `${os.hostname()} 999999`);
    const release = await acquireLock(file);
    assert.equal(await fs.promises.readFile(file, 'utf8'), `${os.hostname()} ${process.pid}`);
    await release();
    assert.equal(fs.existsSync(file), false);
});

test('retry repeats until success and rethrows the last error', async () => {
    let calls = 0;
    assert.equal(await retry(async () => {
        if (++calls < 3) {
            throw new Error('flaky');
        }
        return 'ok';
    }, {delay: 0}), 'ok');
    await assert.rejects(retry(async () => {
        throw new Error('down');
    }, {attempts: 2, delay: 0}), /down/);
});
