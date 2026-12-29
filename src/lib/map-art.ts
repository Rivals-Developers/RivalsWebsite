// Map art for the big match headers: 1600px AVIF copies of the valorant-api.com splash images,
// which are about 3 MB each.
//
// To add a map, save its splash as assets/maps/<name>.avif (1600 x 900, quality 40 to 45):
// lowercase, letters and digits only.
// Until then a match on that map shows a plain header.

import { byFileName } from '#lib/icons.ts'

const mapFiles = import.meta.glob<string>('./assets/maps/*.avif', {
  eager: true,
  import: 'default',
  query: '?no-inline',
})

const mapArt = byFileName(mapFiles)

/** Every map with art, as its file name: "haven". */
export const mapArtNames = [...mapArt.keys()]

/** Url of a map's art, or null if there is no map or no file for it. */
export function mapArtUrl(name: string | null | undefined): string | null {
  return (name && mapArt.get(name.toLowerCase().replace(/[^a-z0-9]/g, ''))) || null
}
