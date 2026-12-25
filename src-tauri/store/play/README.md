# Google Play listing

What Play Console asks for, for the app `app.koona.pin` (English (US) by default, free). The owner fills the console; this folder keeps the texts and the pictures as they were submitted. Public listing: [Koona Pin on Google Play](https://play.google.com/store/apps/details?id=app.koona.pin). Current for app 2.19.1 (697): production released on 31 October 2026 (the closed test with this listing passed review on 26 October 2026). When the app changes what it does, change the texts here and in the console together. 2.35.0 (824) was sent for review on 25 December 2026, straight to Production, with the listing in 14 languages from `fastlane/metadata/android`.

**Before a build with Play Billing goes up** (`bun run build:android -- --play`), Play Console's Monetisation setup must exist: the organization's payments profile, the subscription `supporter` with the auto-renewing base plans `monthly` and `annual` (yearly; `yearly` and `yearly-pin` were saved as monthly by mistake and are inactive), and the one-time product `supporter_5_years` (the one-time purchase, $29.99; the five-year plan's product, renamed «One-time purchase» in Play on 2026-10-25 — it was never bought, and Play does not let an id be renamed). Those ids are the app's (`src-tauri/src/billing/play.rs`) and the server's secrets; a product Play does not know is simply not offered.

The App Bundle is `release/publish/android/<version>/koona-pin-<version>-<build>.aab` from `bun run build:android` with the upload key ([docs/building.md](../../../docs/building.md)).

**The texts and pictures that are sent** live in [`fastlane/metadata/android/`](../../../fastlane/metadata/android/) and go to Play with `fastlane android listing` ([docs/building.md](../../../docs/building.md#store-listings)); the copies of the texts below are the record of what was submitted first, with the reasons. Play's forms that have no API (data safety, content rating, target audience, app access) are still filled by hand from this page.

| Field | Value |
| --- | --- |
| App name (30) | `Koona Pin: Save & Read Later` |
| Category | Productivity |
| Tags | Bookmarks, Productivity, News reader (pick from Play's list) |
| Website | https://koona.app/pin/ |
| Email | the owner's support address |
| Privacy policy | https://koona.app/pin/privacy |
| App icon 512×512 | `fastlane/metadata/android/en-US/images/icon.png` (a full square: Play rounds the corners) |
| Feature graphic 1024×500 | `fastlane/metadata/android/en-US/images/featureGraphic.png` |
| Phone screenshots, in order | `fastlane/metadata/android/en-US/images/phoneScreenshots/`: `1-library.png`, `2-inbox.png`, `3-reading.png` (a feed's post in the reader), `4-search.png`, `5-feeds.png` (1080×2160) |

`bun scripts/play-assets.mjs` redraws the icon and the feature graphic from `app-icon.svg`. The screenshots come from a debug build on the emulator `Medium_Phone_API_37.0` (`bun run tauri android build --debug --apk --target aarch64`, x86_64 on an Intel machine), filled by `bun scripts/play-shots.mjs`: the sample library of the site's shots (`scripts/shots/library.json`) and its feeds, made on the computer by the app's own restore and copied into the app's folder, the previews put in the picture cache, the screen at 1080×2160 (Play refuses a side more than twice the other, and the emulator's 1080×2400 is) and the status bar in demo mode. Each screen is then reached by hand and shot with `bun scripts/play-shots.mjs --shoot <file.png>`. Retaken from 2.33.0 on 18 December 2026; retake them when a shown screen changes.

## Short description (80)

```text
Save links, sort your Inbox, search everything and read later. On your phone.
```

## Full description (4000)

```text
Koona Pin keeps the links you want to come back to: articles, videos, recipes, tools, anything with an address. It is the phone app of Koona Pin for Windows, macOS and Linux.

Save a link
Paste a link or type one, and Koona Pin fetches its title and picture. It notices when a site has a feed, so you can follow it in one tap.

Sort your Inbox
New links wait in the Inbox. Go through them one card at a time: swipe to keep, trash or read later, and file each into a collection with tags.

Find it again
Search looks through titles, addresses, notes and tags as you type, in any language. Filter by collection, tag, favourites or the Reading list.

Read later
The Reading list remembers where you stopped. Reading mode shows an article as clean text, without the page around it.

Follow sites
Follow RSS, Atom and JSON feeds. Posts come straight from the sites to your phone; save the ones worth keeping.

Your library stays on your phone
The library is a file on your device. Koona Pin shows no ads and sends no analytics, telemetry or crash reports. It requests pages, pictures and feeds from the sites of the links you save and the feeds you follow, and asks Google's icon service for the icon of a site that names none. It talks to Koona for your Supporter plan (with a purchase, Google Play's receipt of it and the email you give to claim it), with sync on to the sync relay, which passes your end-to-end encrypted library between your devices and keeps nothing, and for feedback, only when you send it.

Bring your bookmarks
Import bookmarks from a browser's HTML export, and feeds from OPML.

Supporter
Koona Pin is free. Supporter is an optional subscription, or a one-time purchase, bought in the app through Google Play: it adds sync between your phone and your computers, the Paper and Sepia reading themes and the Supporter heart.
```

## What's new of the first production release (2.19.1)

The first release on Google Play, so a summary of the app rather than of changes (500 characters at most):

```text
The first release of Koona Pin for Android. Save any link with its title and picture, sort new links in the Inbox one card at a time, and find them again with search. Read later in a clean reader that remembers where you stopped, follow sites through their RSS feeds, and keep links in collections inside collections, with icons and colours. Supporter, an optional purchase, adds sync with your computers, end-to-end encrypted.
```

Later releases summarise what changed since the previous one, from the changelogs of the versions in between.

## App content (Policy → App content)

- **Privacy policy:** https://koona.app/pin/privacy. Its section "On phones" covers the phone apps: the library in the app's own storage, Android backup and device transfer off. Site icons: its "Network requests" section says that Google's favicon service is asked for a missing one, on every app.
- **Ads:** No, the app contains no ads.
- **App access:** "Yes, some functionality is restricted" (Supporter), with the review account: its email as the user name and its fixed 6-digit code as the password. They live in Play Console and in the server's secrets `REVIEW_EMAIL` and `REVIEW_CODE` (koona-services, `review_sign_in`: the server gives that account an active Supporter plan), never here: ten wrong codes lock it for a day. "Other data required to sign in" (446 of 500 characters), as submitted:

  ```text
  No password: the app signs in with an email and a 6-digit code. Tap the button at the top right of the library (You & sync), then the Koona Pin Supporter card, then "I'm already a Supporter". Enter the email above, tap "Send code", type the 6-digit code given above as the password, tap "Sign in". No need to open the email: that code always works for this account. The account has an active Supporter plan (sync, Paper and Sepia reading themes).
  ```

  Keep "Allow Google to use these credentials for testing" on. If the sign-in screens change, change this text with them.
- **Content rating:** the IARC questionnaire, below.
- **Target audience:** 18 and over. Not designed for children; nothing appeals to them. Younger groups can be added later without the Families policy as long as under 13 stays out.
- **News app:** No (it reads feeds the person chooses; it publishes no news).
- **Data safety:** below.
- **Government apps, financial features, health:** No.
- **AI-made assets** (asked when the listing is saved): the preview video is labelled as made with AI; the icon, the feature graphic and the screenshots are not.

## Content rating (IARC)

Category: **Utility, Productivity, Communication, or Other** (or "All Other App Types", as the questionnaire names it).

| Question | Answer |
| --- | --- |
| Violence, fear, sexuality, nudity, language, controlled substances, crude humour | No |
| Gambling, simulated gambling | No |
| Users interact or exchange content with other users | **Yes**, from the first release after 2.30.1: since 2.33 a person can publish a list of links on addme.dev/pin from the app, and open a list someone else published. There are no comments, messages or profiles to follow. It was No up to 2.30.1 (sync goes between one person's own devices), so the questionnaire was filled again on 25 December 2026. Its follow-ups: user content is not the main content; no public nudity or violence; no blocking, reporting or chat moderation in the app; not limited to invited friends. The ratings stayed as they were, except Germany (USK), now 16+ |
| Shares the user's current location with other users | No |
| Allows purchases of digital goods | Yes: Supporter, as subscriptions (monthly, yearly) and a one-time purchase, through Google Play Billing |
| Web browser or search engine | No |
| Unrestricted internet access, if asked | Yes: reading mode and feeds show pages and posts of any site the person chooses |

## Data safety (proposal)

**Lists since 2.33.** Publishing a list on addme.dev/pin sends that one list to a server of ours, at the person's request: its title, addresses, notes, tags and the author name, bio and links if the person typed them. A Community or Author list also needs a sign-in with an email and a code. The rows below include it, and the form in Play Console was updated with 2.35.0 (Name and Diagnostics added).

What a phone build sends, from the README's "Privacy and where your data lives" and the phone code at 2.8.0. The answers are the owner's; Play's definitions ("collected", "shared", the exemptions) should be read once more before submitting.

- **Does the app collect or share any of the required user data types?** Yes.
- **Is all user data encrypted in transit?** Yes (HTTPS, and WSS for sync).
- **Can people request deletion?** Yes. The app creates an account when a Google Play purchase is claimed by an email, so Play's account-deletion requirement applies, and both parts exist since 2.13.0: in the app, You & sync → the Supporter card → "Delete account…" (now or at the end of the paid period; payments stop at once, the library stays on the devices), and on the web at https://koona.app/pin/delete-account/ (filed in Play Console's App content). The review account cannot be deleted.

| Data type | Collected | Shared | Optional | Purpose | Why |
| --- | --- | --- | --- | --- | --- |
| Personal info → Email address | Yes | No | Yes | Account management; App functionality | The email that claims a Google Play purchase (an account is made for it) and the sign-in of a Supporter with an email code; the sign-in to addme.dev with an email code to publish a Community or Author list; the reply address a person may add to feedback |
| Personal info → Name | Yes | No | Yes | App functionality | The author name a person may type into a list they publish |
| App activity → Other user-generated content | Yes | No | Yes | App functionality | The text of feedback, only when the person sends it; a list the person publishes on addme.dev/pin (public in the catalogue, or open to anyone with the link) |
| App info and performance → Diagnostics | Yes | No | Yes | App functionality | The report a person may attach to feedback: app and system versions; no links, titles, tags or notes |
| Financial info → Purchase history | Yes | No | Yes | App functionality; Account management | A Google Play purchase: the app sends its purchase token and product to Koona's server, which checks it with Google and keeps the token, the product, the order id, its state and paid period, and the account it belongs to. No card or payment details: Google keeps those |

Not declared, with the reason (check each against Play's help before submitting):

- **Device or other IDs** (declared as collected in Play Console all the same, and left so with 2.35.0): a Google Play purchase carries a random id made on the phone for that purchase (the hash of a secret), not a device or advertising id; it only ties the purchase to its claim.
- **The library through sync:** end-to-end encrypted with a key only the person's devices have; the relay passes it between devices online at the same time and keeps nothing.
- **The pages, feeds and pictures of links:** requested from those sites at the person's action (saving a link, following a feed, opening reading mode); they never pass through Koona.
- **Site icons:** for a site that names no icon the app asks Google's favicon service by the site's name, as every Koona Pin app does (owner, 14 December 2026; from 25 October until then the phones asked only the site). Google answers the request at once and the app keeps the picture; nothing links it to the person or to an account. **Check this against Play's data safety definitions before the next release**: a request that only says a site's name, made to serve the picture, reads as neither "collected" nor "shared" user data, but the answer is the owner's, and the privacy policy must say that the service is asked.
