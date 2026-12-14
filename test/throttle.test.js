import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Throttle} from '../lib/throttle.js';
import {createLinkSource, videoCopies} from '../lib/flickr.js';

function fakeClock() {
    const clock = {time: 0, waits: []};
    clock.now = () => clock.time;
    clock.wait = async (ms) => {
        clock.waits.push(ms);
        clock.time += ms;
    };
    return clock;
}

test('acquire paces requests evenly', async () => {
    const clock = fakeClock();
    const throttle = new Throttle({perMinute: 60, now: clock.now, wait: clock.wait});
    for (let i = 0; i < 3; i++) {
        await throttle.acquire();
    }
    assert.equal(clock.time, 2000);
});

test('429 pauses everyone, backs off exponentially and resets on success', async () => {
    const clock = fakeClock();
    const throttle = new Throttle({perMinute: 600, initialBackoff: 60_000, maxBackoff: 150_000,
        now: clock.now, wait: clock.wait});
    throttle.rateLimited();
    throttle.rateLimited(); // a second worker during the same pause changes nothing
    await throttle.acquire();
    assert.equal(clock.time, 60_000);

    throttle.rateLimited();
    await throttle.acquire();
    assert.equal(clock.time, 180_000);
    throttle.rateLimited();
    await throttle.acquire();
    assert.equal(clock.time, 330_000); // capped at maxBackoff

    throttle.succeeded();
    throttle.rateLimited();
    await throttle.acquire();
    assert.equal(clock.time, 390_000);
});

test('gives up after a long continuous limit', async () => {
    const clock = fakeClock();
    const throttle = new Throttle({perMinute: 60, initialBackoff: 60_000, giveUpAfter: 120_000,
        now: clock.now, wait: clock.wait});
    for (let i = 0; i < 3 && !throttle.gaveUp; i++) {
        throttle.rateLimited();
        await throttle.acquire();
    }
    assert.equal(throttle.gaveUp, true);
});

test('link source re-lists once when links get old', async () => {
    const clock = fakeClock();
    let relists = 0;
    const relist = async () => {
        relists++;
        return [{id: '1', url_o: 'fresh-1'}, {id: '2', url_o: 'fresh-2'}];
    };
    const originalUrl = createLinkSource(null, [{id: '1', url_o: 'old-1'}, {id: '2', url_o: 'old-2'}],
        {ttl: 1000, now: clock.now, relist});
    assert.equal(await originalUrl({id: '1'}), 'old-1');
    clock.time = 1001;
    assert.deepEqual(await Promise.all([originalUrl({id: '1'}), originalUrl({id: '2'})]), ['fresh-1', 'fresh-2']);
    assert.equal(relists, 1);
});

test('video copies: best first, without the original, Flash player and dimensionless labels', () => {
    const sizes = [
        {label: 'Video Player', media: 'video', width: 640, height: 1143},
        {label: 'Video Original', media: 'video', width: 1080, height: 1920},
        {label: '700', media: 'video', width: null, height: null},
        {label: '288p', media: 'video', width: 512, height: 910},
        {label: '360p', media: 'video', width: 640, height: 1138},
        {label: 'Original', media: 'photo', width: 1080, height: 1920}
    ];
    assert.deepEqual(videoCopies(sizes).map((size) => size.label), ['360p', '288p']);
});
