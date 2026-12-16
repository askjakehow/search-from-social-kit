# Read your own Instagram account

**Verify against Meta's current docs.** These steps were checked on 2026-12-16;
console labels and access requirements may change. Use a public Business or
Creator account you own/manage. The kit uses Instagram Login and Standard
Access for a role-added account in Development mode; App Review is not required
for this own-account testing path. A service for other people's accounts needs
Advanced Access and the applicable review. See
[Meta's access-level requirements](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login).

1. Create a Meta developer app. Select a Business app/use case that offers the
   Instagram product. Keep the app in Development mode.
2. Add Instagram and choose **API setup with Instagram login**. Use App Roles
   or that setup panel to add your own Instagram account as a tester/role.
   Accept the invitation if shown, log into the account, and generate its token.
   Read `instagram_business_basic` data only; this kit does not need permission
   to publish posts, manage messages, or manage comments. See
   [Meta's app and test-account setup](https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app).
3. Save the Instagram-scoped user ID as `IG_USER_ID`. Save a valid long-lived
   user token as `IG_ACCESS_TOKEN` in repository Actions secrets or your local
   environment. Do not put either key value into chat, source files or screenshots.
4. If necessary, exchange a still-valid short-lived token for a 60-day token:
   make a server-side GET to `https://graph.instagram.com/access_token` with
   grant_type `ig_exchange_token`, your Instagram app secret, and the short-lived
   access_token. Keep the app secret outside the kit. Do not perform this in a
   browser frontend. The app secret is only for the Meta exchange, not a kit env.
5. Before expiry, refresh the valid long-lived token with a server-side GET to
   `https://graph.instagram.com/refresh_access_token`, grant_type
   `ig_refresh_token`, and access_token. It must be at least 24 hours old and
   still valid. Save the returned token and expiry privately; set a reminder
   comfortably before 60 days. Expired tokens must be regenerated.
   Follow [Meta's exchange and refresh instructions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login#long-lived).

Set `source: "instagram"` in sfs.config.json, choose a live writer explicitly,
and leave publisher `none` for the first run. The reader paginates your own
feed videos using graph.instagram.com. It has no scraper, background token
refresh service or Stories ingestion in v1. Facebook Login tokens are not
interchangeable with this Instagram Login adapter.

Missing/expired tokens stop the run with a credential error and no secret
response body. If app roles or permissions are unclear, keep using a local
folder while you check Meta's account setup. No keys are needed for `--dry-run`.

For an export, choose Download your information → JSON, unzip the download,
and keep media paths intact. Point sourcePath at the export root. A plain folder
with `<name>.caption.txt` and `<name>.vtt` or `<name>.transcript.txt` is the stable
fallback. Video is optional. Unrelated/private export sections are not a
supported source and should be removed from the input folder.
