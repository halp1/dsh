/**
 * Install manifest additions. The manifest is public, so nothing here may name
 * a workspace or a session.
 * @module dsh-plugin-notify/pwa
 */
export const SHARE_PATH = '/notify/share'

const ICON = { src: '/icon-192.png', sizes: '192x192', type: 'image/png' }

export function extendManifest(manifest: Record<string, unknown>): void {
  manifest.share_target ??= {
    action: SHARE_PATH,
    method: 'POST',
    enctype: 'multipart/form-data',
    params: {
      title: 'title',
      text: 'text',
      url: 'url',
      files: [{ name: 'files', accept: ['image/*', 'text/*', 'application/pdf', 'application/json', '.md', '.log', '.csv'] }],
    },
  }
  const shortcuts = Array.isArray(manifest.shortcuts) ? manifest.shortcuts as unknown[] : []
  manifest.shortcuts = [{ name: 'New chat', url: '/?notify-new=1', icons: [ICON] }, ...shortcuts]
}
