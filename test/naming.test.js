import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chooseExt, fileName, idFromFileName, sanitizeTitle, takenDate, yearOf} from '../lib/naming.js';

const response = (headers = {}, url = '') => ({headers: new Headers(headers), url});

test('sanitizeTitle drops unsafe characters, edge dots and spaces', () => {
    assert.equal(sanitizeTitle('  ..a/b:c*d?  '), 'a b c d');
    assert.equal(sanitizeTitle('line\nbreak\t tab'), 'line break tab');
    assert.equal(sanitizeTitle(undefined), '');
    assert.equal(sanitizeTitle('...'), '');
});

test('sanitizeTitle limits the length in bytes without splitting characters', () => {
    const title = sanitizeTitle('я'.repeat(100));
    assert.equal(Buffer.byteLength(title), 120);
    assert.equal(title, 'я'.repeat(60));
});

test('fileName puts the id last and survives a round trip', () => {
    assert.equal(fileName({id: '42', title: 'Закат'}, 'jpg'), 'Закат_42.jpg');
    assert.equal(fileName({id: '42', title: ''}, 'mov'), '42.mov');
    for (const photo of [{id: '7', title: 'IMG_1234'}, {id: '8', title: '2014'}, {id: '9', title: ''}]) {
        assert.equal(idFromFileName(fileName(photo, 'jpg')), photo.id);
    }
    assert.equal(idFromFileName('notes.txt'), null);
});

test('takenDate uses the local taken time and falls back to the upload time', () => {
    const date = takenDate({datetaken: '2014-07-12 18:30:05', dateupload: '0'});
    assert.deepEqual(
        [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()],
        [2014, 6, 12, 18, 30, 5]);
    assert.equal(takenDate({datetaken: '0000-00-00 00:00:00', dateupload: '1400000000'}).getTime(), 1400000000000);
    assert.equal(takenDate({dateupload: '1400000000'}).getTime(), 1400000000000);
    assert.equal(yearOf({datetaken: '2009-01-01 12:00:00'}), '2009');
});

test('chooseExt trusts originalformat for photos', () => {
    assert.equal(chooseExt({media: 'photo', originalformat: 'PNG'}, response({'content-type': 'image/jpeg'})), 'png');
    assert.equal(chooseExt({media: 'photo'}, response({'content-type': 'image/heic'})), 'heic');
});

test('chooseExt trusts the server for videos', () => {
    const video = {media: 'video', originalformat: 'jpg'};
    assert.equal(chooseExt({media: 'video', originalformat: 'mp4'}, response()), 'mp4');
    assert.equal(chooseExt({media: 'video', originalformat: 'mov'}, response({'content-type': 'video/mp4'})), 'mp4');
    assert.equal(chooseExt(video, response({'content-type': 'video/quicktime'})), 'mov');
    assert.equal(chooseExt(video, response({'content-disposition': 'attachment; filename="clip.M4V"'})), 'm4v');
    assert.equal(chooseExt(video, response({'content-type': 'application/octet-stream'}, 'https://x/orig.avi')), 'avi');
    assert.equal(chooseExt(video, response()), 'mov');
});
