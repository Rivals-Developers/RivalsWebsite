import type { PageLoad } from './$types'
import { loadAdminTabComponent } from '$lib/admin/tab-components'

export const load: PageLoad = async ({ data }) => ({
  ...data,
  tabComponents: await loadAdminTabComponent(data.tab),
})
