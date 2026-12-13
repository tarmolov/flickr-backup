import {createFlickr} from 'flickr-sdk';
import {mapPool, retry} from './util.js';

const PER_PAGE = 500;
// Everything Flickr knows about a photo, fetched with the listing itself, so a
// photo costs no extra API calls (except videos, see getOriginalUrl).
const PHOTO_EXTRAS = [
    'description', 'license', 'date_upload', 'date_taken', 'original_format', 'last_update', 'geo',
    'tags', 'machine_tags', 'o_dims', 'views', 'media', 'path_alias', 'url_o'
].join(',');

export function createClient(auth) {
    const {flickr} = createFlickr(auth);
    return (method, params = {}) => retry(() => flickr(method, params), {label: method});
}

// Collects all pages and fails if they add up to less than the reported total:
// a page lost in the middle must not look like a complete listing.
async function getAllPages(call, method, params, pick) {
    const items = new Map();
    let total = 0;
    for (let page = 1, pages = 1; page <= pages; page++) {
        const response = pick(await call(method, {...params, per_page: PER_PAGE, page}));
        pages = Number(response.pages);
        total = Number(response.total);
        for (const item of response.items) {
            items.set(item.id, item);
        }
    }
    if (items.size < total) {
        throw new Error(`${method} returned ${items.size} of ${total} items`);
    }
    return [...items.values()];
}

// The whole photostream (photos and videos, any privacy), not only albums.
export async function listPhotos(call) {
    return getAllPages(call, 'flickr.people.getPhotos', {user_id: 'me', extras: PHOTO_EXTRAS},
        ({photos}) => ({pages: photos.pages, total: photos.total, items: photos.photo}));
}

export async function listAlbums(call, userId, concurrency) {
    const sets = await getAllPages(call, 'flickr.photosets.getList', {user_id: userId},
        ({photosets}) => ({pages: photosets.pages, total: photosets.total, items: photosets.photoset}));
    const albums = [];
    await mapPool(sets, concurrency, async (set) => {
        const photos = await getAllPages(call, 'flickr.photosets.getPhotos', {photoset_id: set.id, user_id: userId},
            ({photoset}) => ({pages: photoset.pages, total: photoset.total, items: photoset.photo}));
        albums.push({
            id: set.id,
            title: set.title._content,
            description: set.description._content,
            date_create: set.date_create,
            date_update: set.date_update,
            primary: set.primary,
            photos: photos.map((photo) => photo.id)
        });
    });
    return albums;
}

// The file does not exist on Flickr, e.g. a video whose processing failed years ago:
// only a placeholder frame is left, so there is nothing to back up.
export class UnavailableError extends Error {}

// `url_o` of a video is its poster frame, the video itself is the "Video Original" size.
export async function getOriginalUrl(call, photo) {
    if (photo.media !== 'video' && photo.url_o) {
        return photo.url_o;
    }
    const {sizes} = await call('flickr.photos.getSizes', {photo_id: photo.id});
    const label = photo.media === 'video' ? 'Video Original' : 'Original';
    const size = sizes.size.find((candidate) => candidate.label === label);
    if (!size) {
        throw new UnavailableError(`no "${label}" size on Flickr`);
    }
    return size.source;
}
