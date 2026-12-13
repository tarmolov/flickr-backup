export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function log(...args) {
    console.log(new Date().toISOString(), ...args);
}

// Retries any error with exponential backoff: Flickr answers rate limits and
// outages both with HTTP errors and with `stat: fail`, so we don't try to tell them apart.
export async function retry(fn, {attempts = 5, delay = 2000, label = ''} = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (err) {
            if (attempt >= attempts) {
                throw err;
            }
            const wait = delay * 2 ** (attempt - 1);
            log(`retry ${attempt}/${attempts - 1} in ${wait / 1000}s: ${label} — ${err.message}`);
            await sleep(wait);
        }
    }
}

export async function mapPool(items, concurrency, fn) {
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const item = items[next++];
            await fn(item);
        }
    };
    await Promise.all(Array.from({length: Math.min(concurrency, items.length)}, worker));
}
