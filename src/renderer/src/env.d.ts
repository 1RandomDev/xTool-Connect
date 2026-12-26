/// <reference types="svelte" />
/// <reference types="vite/client" />
import type { XtoolApi } from '../../shared/api.ts';

declare global {
    interface Window {
        xtool: XtoolApi;
    }
}
