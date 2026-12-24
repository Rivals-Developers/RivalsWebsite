// SvelteKit 3 no longer types these modules. They hold only the variables in src/env.ts, so
// reading one that isn't listed there is a type error.
declare module '$env/dynamic/private' {
  import * as env from '$app/env/private'
  export { env }
}

declare module '$env/dynamic/public' {
  import * as env from '$app/env/public'
  export { env }
}
