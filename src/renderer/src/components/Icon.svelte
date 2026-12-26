<!-- A Font Awesome icon in the text color. It is as high as the font size. -->
<script lang="ts">
    import type { IconDefinition } from '@fortawesome/free-solid-svg-icons';

    let { icon }: { icon: IconDefinition } = $props();

    const [width, height, , , path] = $derived(icon.icon);
</script>

<svg viewBox="0 0 {width} {height}" aria-hidden="true">
    <path d={typeof path === 'string' ? path : path.join(' ')} />
</svg>

<style>
    svg {
        display: block;
        height: 1em;
        fill: currentColor;
        /* Some icons are slightly larger than their view box */
        overflow: visible;
    }
</style>
