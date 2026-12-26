import { mdsvex } from 'mdsvex'
import adapter from '@sveltejs/adapter-vercel'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import devtoolsJson from 'vite-plugin-devtools-json'
import tailwindcss from '@tailwindcss/vite'
import { sveltekit } from '@sveltejs/kit/vite'
import type { PreprocessorGroup } from 'svelte/compiler'

/**
 * Lets a component keep its styles in a sibling file via
 * `<style src="./page.css"></style>`. The file is inlined before compiling,
 * so the CSS stays scoped to the component exactly like an inline block.
 */
const externalStyles: PreprocessorGroup = {
  name: 'external-styles',
  style({ attributes, filename }) {
    if (typeof attributes.src !== 'string' || !filename) return
    const path = resolve(dirname(filename), attributes.src)
    const { src: _src, ...rest } = attributes
    return { code: readFileSync(path, 'utf8'), dependencies: [path], attributes: rest }
  },
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    mdsvex(),
    sveltekit({
      preprocess: externalStyles,
      extensions: ['.svelte', '.svx'],
      // Deployed on Vercel. Functions are serverless, so per-process memory
      // (caches, the HenrikDev pacer) is per instance; durable limits live in
      // Postgres (see #lib/server/rate-limit).
      adapter: adapter({ runtime: 'nodejs24.x' }),
    }),
    devtoolsJson(),
  ],

  // Every icon is its own module, so shared ones each became a file under 1 KB. One shared
  // file (with the Svelte runtime they import) halves the scripts a page requests.
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            codeSplitting: {
              groups: [{ name: 'icons', test: /@lucide\/svelte\//, minShareCount: 2 }],
            },
          },
        },
      },
    },
  },

  // A local production build leaves the Vercel output in .vercel/. Vite must
  // not watch it: the browser tests hang while it churns through those files.
  server: { watch: { ignored: ['**/.vercel/**'] } },

  test: {
    expect: { requireAssertions: true },

    projects: [
      {
        extends: './vite.config.ts',

        test: {
          name: 'client',

          browser: {
            enabled: true,
            provider: playwright(),
            instances: [{ browser: 'chromium', headless: true }],
            // The tests look elements up by part of their text.
            locators: { exact: false },
          },

          include: ['src/**/*.svelte.{test,spec}.{js,ts}'],
          exclude: ['src/lib/server/**'],
        },
      },

      {
        extends: './vite.config.ts',

        test: {
          name: 'server',
          environment: 'node',
          include: ['src/**/*.{test,spec}.{js,ts}', 'scripts/**/*.test.ts'],
          exclude: ['src/**/*.svelte.{test,spec}.{js,ts}'],
        },
      },
    ],
  },
})
