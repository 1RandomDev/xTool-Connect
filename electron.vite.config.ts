import { defineConfig } from 'electron-vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
    main: {},
    preload: {},
    renderer: {
        plugins: [svelte()],
        build: {
            // Emit images as files; inlined SVG data URLs break inside CSS url()
            assetsInlineLimit: 0,
        },
    },
});
