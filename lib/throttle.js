import {log, sleep} from './util.js';

// Paces downloads from Flickr's CDN and makes all workers back off together when it
// answers 429: CloudFront limits the whole IP and sends no Retry-After.
export class Throttle {
    constructor({
        perMinute,
        initialBackoff = 60_000,
        maxBackoff = 30 * 60_000,
        giveUpAfter = 3 * 60 * 60_000,
        now = Date.now,
        wait = sleep
    }) {
        Object.assign(this, {interval: 60_000 / perMinute, initialBackoff, maxBackoff, giveUpAfter, now, wait});
        this.nextSlot = 0;
        this.pausedUntil = 0;
        this.backoff = 0;
        this.limitedSince = null;
        this.gaveUp = false;
    }

    async acquire() {
        for (;;) {
            const now = this.now();
            const at = Math.max(this.nextSlot, this.pausedUntil);
            if (at <= now) {
                this.nextSlot = now + this.interval;
                return;
            }
            await this.wait(at - now);
        }
    }

    rateLimited() {
        const now = this.now();
        if (now < this.pausedUntil) {
            return; // another worker has already paused everyone
        }
        this.limitedSince ??= now;
        if (now - this.limitedSince >= this.giveUpAfter) {
            this.gaveUp = true;
            log(`Flickr keeps rate limiting for ${Math.round((now - this.limitedSince) / 60_000)} min, giving up this run`);
            return;
        }
        this.backoff = Math.min(this.backoff ? this.backoff * 2 : this.initialBackoff, this.maxBackoff);
        this.pausedUntil = now + this.backoff;
        log(`rate limited by Flickr, pausing downloads for ${this.backoff / 60_000} min`);
    }

    succeeded() {
        this.backoff = 0;
        this.limitedSince = null;
    }
}
