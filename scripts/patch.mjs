// The latest patch: the one data window. Builds, ability orders, styles, validation panels and tier lists count only
// games from PATCH_SINCE on. Bump both on a new patch. api.deadlock-api.com/v1/patches lags; the Steam news feed
// (api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=1422450) is current: PATCH_SINCE is the post's unix time.
// 11-30-2026 was posted 2026-11-30 10:23 AM ET (unix 1796052223).
export const PATCH_NAME = '11-30-2026';
export const PATCH_SINCE = 1796052223;
