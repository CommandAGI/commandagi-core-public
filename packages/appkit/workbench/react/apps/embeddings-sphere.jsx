/**
 * The embedding sphere as a bundled part (apps.json `embeddings-sphere`, kind "part"; docs/home.md § the map): the
 * shell's Home mounts it in the map's stage (bundled.js mountPart) with the scene's callbacks in
 * `services.embeddings`, and embeddings-scene.js draws it with the 3D app's three.js. The part is the one place the
 * shell reaches three.js from; the shell itself stays dependency-free.
 */
import { createElement as h, useEffect, useRef } from 'react';
import { createEmbeddingScene } from './embeddings-scene.js';

export default function EmbeddingsSphere({ workbench }) {
    const ref = useRef(null);
    const scene = workbench?.services?.embeddings ?? null;
    useEffect(() => {
        if (!ref.current || !scene)
            return undefined;
        let api = null;
        try {
            api = createEmbeddingScene(ref.current, scene);
        }
        catch (e) {
            scene.onLost?.(e?.message ?? String(e));
            return undefined;
        }
        scene.onReady?.(api);
        return () => api.dispose();
    }, [scene]);
    return h('div', { ref, className: 'map-scene', 'data-map-scene': '' });
}
