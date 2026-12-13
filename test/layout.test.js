import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';
import {planLayout} from '../lib/layout.js';

const album = (id, title, created, photos) => ({id, title, date_create: String(created), photos});

test('folders mirror collections and albums', () => {
    const {folderOf, albumDirs} = planLayout({
        noAlbumDir: 'No album',
        collections: [
            {id: 'c1', title: 'Life', albums: [], collections: [{id: 'c2', title: '2019', albums: ['a1'], collections: []}]},
            {id: 'c3', title: 'Work', albums: ['a2', 'a1'], collections: []}
        ],
        albums: [album('a1', '2019.05.01 (May)', 10, ['p1']), album('a2', 'Yandex', 20, ['p2']), album('a3', 'Loose', 30, ['p3'])]
    });
    assert.equal(albumDirs.get('a1'), path.join('Life', '2019', '2019.05.01 (May)')); // first collection wins
    assert.equal(folderOf({id: 'p2'}), path.join('Work', 'Yandex'));
    assert.equal(folderOf({id: 'p3'}), 'Loose');
    assert.equal(folderOf({id: 'p4', datetaken: '2011-01-02 03:04:05'}), path.join('No album', '2011'));
});

test('a photo in several albums lives in the earliest created one', () => {
    const {folderOf} = planLayout({
        noAlbumDir: 'No album',
        collections: [],
        albums: [album('a2', 'Best of', 50, ['p1']), album('a1', 'Trip', 10, ['p1', 'p2'])]
    });
    assert.equal(folderOf({id: 'p1'}), 'Trip');
});

test('clashing folder names get the album id', () => {
    const {albumDirs} = planLayout({
        noAlbumDir: 'No album',
        collections: [{id: 'c1', title: 'Life', albums: [], collections: []}],
        albums: [album('a1', 'Dolls', 1, []), album('a2', 'dolls', 2, []), album('a3', 'Life', 3, []),
            album('a4', 'No album', 4, []), album('a5', '', 5, []), album('a6', 'a/b', 6, [])]
    });
    assert.deepEqual([...albumDirs.values()], ['Dolls', 'dolls (a2)', 'Life (a3)', 'No album (a4)', 'a5', 'a b']);
});
