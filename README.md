# Swipejog

[swipejog.com](https://swipejog.com)

Turn your Snapchat Memories export into your own swipeable video library, on your own Cloudflare account.

<a href="https://swipejog.com"><img src="docs/swipejog.webp" width="320" alt="Swiping up through old Spectacles clips in Swipejog, then tapping the date to jump to another month"></a>

- **Swipe up for the next clip.** Shuffle, or play by date. Tap the date to jump to any month.
- **Made for Spectacles, fine without them.** Round clips fill the screen and stay level while you turn your phone. Other videos play normally. If your library has no Spectacles clips, the round view, its setting and the motion prompt never appear.
- **Import in the browser.** Pick the export zips as they came. There is nothing to install.
- **Private until you say otherwise.** Only you, people you invite, or anyone with the link. You can switch at any time.

## Set it up

You need a free Cloudflare account with R2 storage turned on. Cloudflare asks for a payment card to turn on R2, even if you stay inside the free allowance.

### With the button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/liminalprompt/swipejog)

Cloudflare copies this project to your GitHub or GitLab account, creates the storage bucket, and asks for an `ADMIN_PASSWORD`. Use 12 or more characters.

### With a terminal

You need [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org/) 22 or newer.

```bash
git clone https://github.com/liminalprompt/swipejog.git
```

```bash
cd swipejog
```

```bash
npm install
```

```bash
npx wrangler login
```

```bash
npx wrangler deploy
```

This creates the storage bucket and prints your site's address. Then set your admin password, 12 or more characters:

```bash
npx wrangler secret put ADMIN_PASSWORD
```

### Sign in

Your site is at `https://swipejog.<your-subdomain>.workers.dev`, or under the name you picked. Add `/admin` to the address and sign in with your password. **Sign out** ends the session on every device.

## Add your clips

1. In Snapchat, open **Settings > My Data**, include your Memories, and request the export. Download every part when it is ready, because the links expire.
2. On a computer, open `/admin` and choose all the zip files at once, or the unzipped folder.
3. If the export has both kinds of video, choose **Spectacles only** or **Everything**, then upload.

<img src="docs/admin.png" width="520" alt="The admin page, with six videos found in an export and a choice of Spectacles only or Everything">

Choose all the parts together. One of them holds `memories_history.json`, which has the correct capture times. Files in some exports are stamped hours off, and the importer uses that index to fix them.

If an upload stops, choose the same files again. Clips that are already there are skipped.

## Choose who can watch

Set this under **Who can watch** in `/admin`.

| Setting | Who gets in |
| --- | --- |
| Only me (default) | You, with the admin password |
| People I invite | Anyone you allow through Cloudflare Access |
| Anyone with the link | Everyone. Every clip that is not hidden can be watched and downloaded |

**To invite people with Cloudflare Access:** in the Cloudflare dashboard, open **Workers & Pages**, select this Worker, open its **Access** tab, choose **Protect this Worker behind Access**, then **All traffic**, and add the email addresses you want to allow. Then pick **People I invite** in `/admin`. You do both because the app also checks that Access really signed the visitor in. If Access is ever turned off, the library closes instead of opening.

To go public later, pick **Anyone with the link** and turn Access off for the Worker.

**Hide** in the clip list takes one clip out of the library without deleting it. Hiding works at once. Visitors may wait about a minute to see clips you add or delete.

## Use your own domain

Add the domain to Cloudflare. Then in the Worker's **Settings > Domains & Routes**, choose **Add > Custom Domain**. Without one, the `workers.dev` address is free and works the same way. The app sends visitors to `https://` and tells browsers to keep using it.

## What it costs

R2 includes 10 GB of storage a month for free and does not charge for downloads. Past that it is $0.0185 per GB each month for new subscriptions from January 2027. A 20 GB library is about $0.19 a month. See [R2 pricing](https://developers.cloudflare.com/r2/pricing/).

## Privacy

- Files are read in your browser. Only the clips you confirm are uploaded, and only to your own bucket.
- GPS and other embedded tags are blanked before upload, including location recorded as its own track. The picture and sound are not changed. A video with hidden data the importer cannot remove is left out.
- Clips get new names made from their date and content, so Snapchat's file names are not published.
- Dates and times are shown to anyone who can watch.
- There is no analytics and nothing loads from other sites. Search engines are asked not to index the library.

## Limits

- Videos only. Photos, captions and stickers in the export are skipped.
- 100 MB per clip, which is Cloudflare's upload limit on the free plan.
- A clip counts as Spectacles when it is square and at least 1000 pixels wide. The round view was built around 1088 and 1280 pixel exports, so other sizes may need the crop adjusted in `web/style.css`.
- Some clips, mostly from newer Spectacles, are HEVC video. iPhones, Macs and most current versions of Chrome play them. Where a browser cannot, the viewer says so.
- Snapchat splits long recordings into 10 second pieces. They play as separate clips.

## What has been tested

This is a first release. The unit tests pass, and importing, watching and the privacy settings were checked in a desktop browser with the site running on a computer, using made-up clips.

Not tested yet:

- the Deploy to Cloudflare button, and a site running on Cloudflare
- inviting people through Cloudflare Access
- a real Snapchat export
- tilting a real phone

If you try one of these, please [open an issue](https://github.com/liminalprompt/swipejog/issues) and say how it went. Leave out your clips and export files.

## Work on it

Copy `.dev.vars.example` to `.dev.vars` and set a password, then:

```bash
npm run dev
```

```bash
npm test
```

| File | What it does |
| --- | --- |
| `src/app.js` | Routes, sign-in, privacy and storage |
| `web/import.js.txt` | Reads zips, MP4 headers and Snapchat's index in the browser |
| `web/viewer.js.txt` | The swipeable viewer and the round view |
| `web/admin.js.txt` | The admin page |

Browser scripts end in `.txt` so that Wrangler bundles them as text.

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. This project is not affiliated with Snap Inc. Snapchat and Spectacles are trademarks of Snap Inc.
