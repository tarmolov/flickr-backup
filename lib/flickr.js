import {createFlickr} from 'flickr-sdk';
import {mapPool, retry} from './util.js';

const PER_PAGE = 500;
// Everything Flickr knows about a photo, fetched with the listing itself, so a
// photo costs no extra API calls (except videos, see createLinkSource).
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

// Collections are Flickr's folders of albums, nested up to several levels.
export async function listCollections(call, userId) {
    const {collections} = await call('flickr.collections.getTree', {user_id: userId});
    const toTree = (nodes = []) => nodes.map((collection) => ({
        id: collection.id,
        title: collection.title,
        description: collection.description,
        albums: (collection.set || []).map((set) => set.id),
        collections: toTree(collection.collection)
    }));
    return toTree(collections.collection);
}

// Listings give normalized tags ("newyear"); the spelling the user typed ("New Year")
// comes from one call for all their tags.
export async function listRawTags(call) {
    const {who} = await call('flickr.tags.getListUserRaw', {});
    // Numeric tags come as numbers ("clean": 2011), photo listings have them as strings.
    return new Map((who.tags.tag || []).map((tag) => {
        const raw = tag.raw?.[0];
        return [String(tag.clean), String(raw?._content ?? raw ?? tag.clean)];
    }));
}

// The file does not exist on Flickr, e.g. a video whose processing failed years ago:
// only a placeholder frame is left, so there is nothing to back up.
export class UnavailableError extends Error {}

// Signed CDN links (`url_o`) expire about 70 minutes after the listing, so a long run
// re-lists the photostream for fresh ones: ~50 API calls per 25k photos instead of
// a getSizes call per photo. `url_o` of a video is its poster frame, the video itself
// is the "Video Original" size.
export function createLinkSource(call, photos, {ttl = 45 * 60_000, now = Date.now, relist = listPhotos} = {}) {
    let links = new Map(photos.map((photo) => [photo.id, photo.url_o]));
    let listedAt = now();
    let refreshing = null;
    return async function originalUrl(photo) {
        if (photo.media === 'video') {
            return getSizesUrl(call, photo);
        }
        if (now() - listedAt > ttl) {
            refreshing ??= (async () => {
                const startedAt = now();
                const fresh = await relist(call);
                links = new Map(fresh.map((item) => [item.id, item.url_o]));
                listedAt = startedAt;
            })().finally(() => {
                refreshing = null;
            });
            await refreshing;
        }
        return links.get(photo.id) || getSizesUrl(call, photo);
    };
}

// Transcoded copies of a video, best first. Old videos sometimes lost their original on
// Flickr ("Video Original" answers 404) and only these are left. Skips the Flash player
// and labels without dimensions, which answer 404 too.
export function videoCopies(sizes) {
    return sizes
        .filter((size) => size.media === 'video' && Number(size.width) &&
            !['Video Original', 'Video Player'].includes(size.label))
        .sort((a, b) => b.width * b.height - a.width * a.height);
}

export async function listVideoCopies(call, photo) {
    const {sizes} = await call('flickr.photos.getSizes', {photo_id: photo.id});
    return videoCopies(sizes.size);
}

async function getSizesUrl(call, photo) {
    const {sizes} = await call('flickr.photos.getSizes', {photo_id: photo.id});
    const label = photo.media === 'video' ? 'Video Original' : 'Original';
    const size = sizes.size.find((candidate) => candidate.label === label);
    if (!size) {
        throw new UnavailableError(`no "${label}" size on Flickr`);
    }
    return size.source;
}
