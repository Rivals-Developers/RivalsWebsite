// Map art for the big match headers: 1600px WebP copies of the valorant-api.com splash images,
// which are about 3 MB each.
//
// To add a map, save its splash as assets/maps/<name>.webp: lowercase, letters and digits only.
// Until then a match on that map shows a plain header.

import { byFileName } from '#lib/icons.ts'

const mapFiles = import.meta.glob<string>('./assets/maps/*.webp', {
  eager: true,
  import: 'default',
  query: '?no-inline',
})

const mapArt = byFileName(mapFiles)

/** Url of a map's art, or null if there is no map or no file for it. */
export function mapArtUrl(name: string | null | undefined): string | null {
  return (name && mapArt.get(name.toLowerCase().replace(/[^a-z0-9]/g, ''))) || null
}
