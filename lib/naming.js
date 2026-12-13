import * as path from 'path';

// Characters that break SMB clients (Windows, macOS) or paths in general.
const UNSAFE_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const MAX_TITLE_BYTES = 120;
const IMAGE_FORMATS = new Set(['jpg', 'jpeg', 'png', 'gif']);
const MIME_EXTENSIONS = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/heic': 'heic',
    'image/tiff': 'tif',
    'image/webp': 'webp',
    'video/quicktime': 'mov',
    'video/mp4': 'mp4',
    'video/x-m4v': 'm4v',
    'video/x-msvideo': 'avi',
    'video/3gpp': '3gp',
    'video/mpeg': 'mpg',
    'video/x-ms-wmv': 'wmv',
    'video/webm': 'webm'
};

function truncateUtf8(text, maxBytes) {
    let result = '';
    let bytes = 0;
    for (const char of text) {
        bytes += Buffer.byteLength(char);
        if (bytes > maxBytes) {
            break;
        }
        result += char;
    }
    return result;
}

// Leading `@` too: Synology keeps service folders like `@eaDir` under such names.
function trimDotsAndSpaces(text) {
    return text.replace(/^[.@\s]+|[.\s]+$/g, '');
}

export function sanitizeTitle(title) {
    const cleaned = String(title ?? '').replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ');
    return trimDotsAndSpaces(truncateUtf8(trimDotsAndSpaces(cleaned), MAX_TITLE_BYTES));
}

// `<title>_<id>.<ext>` or `<id>.<ext>`: the id makes the name unique and lets us
// find the photo on disk even after it is renamed on Flickr.
export function fileName(photo, ext) {
    const title = sanitizeTitle(photo.title);
    return `${title ? `${title}_` : ''}${photo.id}.${ext}`;
}

export function idFromFileName(name) {
    const match = /(?:^|_)(\d+)\.[a-z0-9]+$/i.exec(name);
    return match ? match[1] : null;
}

// Flickr's `datetaken` is local time without a zone, so it is parsed in the
// process time zone (set TZ to the NAS zone). Unknown dates fall back to the upload time.
export function takenDate(photo) {
    const taken = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(photo.datetaken || '');
    if (taken && Number(taken[1]) >= 1826 && Number(taken[2]) >= 1 && Number(taken[3]) >= 1) {
        const [, year, month, day, hours, minutes, seconds] = taken.map(Number);
        return new Date(year, month - 1, day, hours, minutes, seconds);
    }
    return new Date(Number(photo.dateupload) * 1000);
}

export function yearOf(photo) {
    return String(takenDate(photo).getFullYear());
}

export function extFromResponse(res) {
    const disposition = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get('content-disposition') || '');
    if (disposition) {
        const ext = path.extname(decodeURIComponent(disposition[1])).slice(1);
        if (ext) {
            return ext.toLowerCase();
        }
    }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (MIME_EXTENSIONS[type]) {
        return MIME_EXTENSIONS[type];
    }
    try {
        return path.extname(new URL(res.url).pathname).slice(1).toLowerCase() || null;
    } catch {
        return null;
    }
}

// For videos `originalformat` is unreliable: it says `jpg` for most of them and
// `mov` for files Flickr serves as MP4, so the server's answer wins.
export function chooseExt(photo, res) {
    const format = (photo.originalformat || '').toLowerCase();
    if (photo.media === 'video') {
        return extFromResponse(res) || (format && !IMAGE_FORMATS.has(format) ? format : null) || 'mov';
    }
    return format || extFromResponse(res) || 'jpg';
}
