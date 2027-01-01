// mediaUrl — tiny helpers for telling package / add-on media apart.
//
// Package and add-on "photo" slots store a public URL string in the `avatars`
// bucket. A slot can now hold an MP4 video instead of an image. We detect that
// by file extension (the uploader only accepts MP4, and keeps the .mp4
// extension on the stored path), ignoring any ?t=cache-bust query string.
//
// Everything that renders a slot checks isVideoUrl() and draws a <video> with
// a poster frame instead of an <img>. Nothing else about the model changes —
// it's still just a URL on the package/add-on.

export const MAX_VIDEO_BYTES = 30 * 1024 * 1024; // 30 MB hard cap

/** True when the URL points at an uploaded video (MP4). */
export function isVideoUrl(url?: string | null): boolean {
  if (!url) return false;
  // Strip query (?t=...) / hash before testing the extension.
  const clean = url.split('?')[0].split('#')[0];
  return /\.(mp4|m4v|mov|webm)$/i.test(clean);
}

/**
 * Validate a chosen file for a media slot. Returns an error string to show the
 * user, or null when the file is acceptable. Images keep their existing (loose)
 * handling; videos must be MP4 and within the size cap.
 */
export function validateMediaFile(file: File): string | null {
  const isVideo = file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm)$/i.test(file.name);
  if (!isVideo) return null; // image — existing rules apply
  const isMp4 = file.type === 'video/mp4' || /\.mp4$/i.test(file.name);
  if (!isMp4) {
    return 'Videos must be MP4. Other formats (like .mov) won\u2019t play for everyone — please export or convert to MP4 first.';
  }
  if (file.size > MAX_VIDEO_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(0);
    return `That video is ${mb} MB. The limit is 30 MB — trim it or export at a lower resolution.`;
  }
  return null;
}
