import * as path from 'path';
import {sanitizeTitle, yearOf} from './naming.js';

const byCreated = (a, b) => Number(a.date_create) - Number(b.date_create) || a.id.localeCompare(b.id, 'en', {numeric: true});

// Folders mirror Flickr: collections → album. A photo in several albums is stored once,
// in the earliest created album (later ones are usually "best of" picks), photos outside
// albums go to `<noAlbumDir>/<year>`. Returns photo → folder and album id → folder.
export function planLayout({albums, collections, noAlbumDir}) {
    const taken = new Set([noAlbumDir.toLowerCase()]);
    const collectionPath = new Map();
    const walk = (nodes, parent) => {
        for (const collection of nodes) {
            const dir = path.join(parent, sanitizeTitle(collection.title) || collection.id);
            taken.add(dir.toLowerCase());
            for (const albumId of collection.albums) {
                if (!collectionPath.has(albumId)) {
                    collectionPath.set(albumId, dir);
                }
            }
            walk(collection.collections, dir);
        }
    };
    walk(collections, '');

    const sorted = [...albums].sort(byCreated);
    const albumDirs = new Map();
    for (const album of sorted) {
        const parent = collectionPath.get(album.id) || '';
        let dir = path.join(parent, sanitizeTitle(album.title) || album.id);
        // Case-insensitive: SMB clients on macOS and Windows would merge such folders.
        if (taken.has(dir.toLowerCase())) {
            dir = `${dir} (${album.id})`;
        }
        taken.add(dir.toLowerCase());
        albumDirs.set(album.id, dir);
    }

    const primaryAlbum = new Map();
    for (const album of sorted) {
        for (const photoId of album.photos) {
            if (!primaryAlbum.has(photoId)) {
                primaryAlbum.set(photoId, album.id);
            }
        }
    }

    const folderOf = (photo) => primaryAlbum.has(photo.id) ?
        albumDirs.get(primaryAlbum.get(photo.id)) :
        path.join(noAlbumDir, yearOf(photo));
    return {folderOf, albumDirs};
}
