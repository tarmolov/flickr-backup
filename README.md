## Flickr backup
A script that backs up a whole [Flickr](https://flickr.com/) account to a local folder:
every photo and video in original quality plus all metadata. Designed for a NAS
photo library (e.g. Synology Photos), works with any folder.

The previous version (album folders, upload to S3) is at commit `85c4278`.

### What you get
```
backup/
├── Life/                         # a collection
│   └── 2014/                     # a nested collection
│       └── 2014.07.12 (Baikal)/  # an album
│           ├── IMG_1234_8754321.jpg
│           └── Sunset_8754399.mov
├── Some album outside collections/ …
├── No album/2015/ …              # photos outside albums, by year taken
└── _flickr/
    ├── photos.jsonl      # one photo per line: title, description, tags, geo, dates, albums, file
    ├── albums.json       # albums with ordered photo ids and their folders
    ├── collections.json  # the collection tree
    └── last-run.json     # summary of the last run
```
* The whole photostream, not only albums: photos outside albums are included.
* Folders mirror collections and albums. A photo in several albums is stored once, in
  the earliest created one; `albums.json` keeps every membership. When an album is renamed
  or moved on Flickr, its files move along on the next run.
* File names `<title>_<id>.<ext>`. The id makes a file findable after it is renamed or
  moved on Flickr, so nothing is downloaded twice.
* Tags are kept as the author typed them (`New Year`), not only normalized (`newyear`).
* File modification time = date taken, so photo apps without EXIF dates (videos,
  screenshots) still place files right on the timeline. Flickr gives the date without a
  time zone: run the script with `TZ` set to your zone.
* Originals are saved byte for byte, metadata goes to `_flickr/` only.
* Nothing is ever deleted: things removed from Flickr stay on disk and are marked
  `goneFromFlickr` in the metadata.

### Reliability
* Downloads are streamed to a `.part` file and renamed only after the size check, so an
  interrupted run never leaves a file that looks complete. Error pages and Flickr's
  "photo unavailable" placeholder are rejected.
* API calls and downloads are retried with backoff.
* Downloads are paced (`DOWNLOADS_PER_MINUTE`): Flickr's CDN lets one IP download about
  1000–1150 originals an hour and answers 429 above that. On a 429 all downloads pause
  together, from 1 up to 30 minutes; after 3 hours of continuous limiting the run stops
  and the next one continues. A first run of a large library takes about a day per
  25 000 photos.
* A long run saves metadata every 10 minutes, so a photo library can pick up new files
  before the run ends.
* The photostream is listed with all fields in pages of 500, so a photo costs no extra API
  calls (a video costs one), far below Flickr's 3600 calls per hour. Signed download links
  expire in about an hour, so a long run re-lists the photostream every 45 minutes.
* A lock file prevents two runs on the same folder.
* Some old videos lost their original on Flickr ("Video Original" answers 404). Then the
  best transcoded copy left (e.g. 360p) is saved instead and marked `savedSize` in the
  metadata and `lowQuality` in the run summary.
* Exit code 1 if any photo failed or is still missing on disk. Files Flickr itself does
  not have (videos whose processing failed) are listed as `unavailable` and don't fail
  the run. The profile photo counter sometimes includes photos no API method returns;
  that is only a warning.

### Prerequisites
[Apply for API key](https://www.flickr.com/services/apps/create/apply/) and
```
$ git clone https://github.com/flickr/flickr-sdk.git
$ cd flickr-sdk
$ nvm use 18
$ npm install && npm run build
$ cd examples
$ openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -sha256 -days 3650 -nodes -subj "/C=XX/ST=StateName/L=CityName/O=CompanyName/OU=CompanySectionName/CN=CommonNameOrHostname"
$ FLICKR_CONSUMER_KEY=<YOUR_APIKEY>  FLICKR_CONSUMER_SECRET=<YOUR_SECRET> node oauth.mjs
```

Save credentials to `secrets.json`:
```
{
    "flickr": {
        "consumerKey": "",
        "consumerSecret": "",
        "oauthToken": "",
        "oauthTokenSecret": ""
    }
}
```

### Quick start
```
$ git clone https://github.com/tarmolov/flickr-backup.git
$ cd flickr-backup
$ npm install
$ TZ=Europe/Moscow BACKUP_DIR=/path/to/backup npm start
```

| Variable | Default | Meaning |
|---|---|---|
| `BACKUP_DIR` | required | Where to store photos |
| `NO_ALBUM_DIR` | `No album` | Folder for photos outside albums |
| `SECRETS_PATH` | `./secrets.json` | Flickr credentials |
| `TZ` | system | Time zone of Flickr's "date taken" |
| `DRY_RUN` | — | Only list Flickr and compare with the disk |
| `LIMIT` | — | Download at most N new files (for a test run) |
| `CONCURRENCY` | `4` | Parallel downloads |
| `DOWNLOADS_PER_MINUTE` | `18` | Download pace |

```
$ npm test
```
