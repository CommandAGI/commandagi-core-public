/** Screen, UVC camera and microphone: a MediaStream the page records into the stream's one media file. */
export async function open({ channel, services }) {
    const media = channel.transport === 'usb-video' ? await services.cameras.connect()
        // This computer's own screen: the picker opens on whole screens (a window or tab is still the person's choice).
        : channel.transport === 'display-capture' ? await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'monitor' }, audio: false, monitorTypeSurfaces: 'include', selfBrowserSurface: 'exclude' })
            : await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    return {
        status: 'live',
        media,
        busy: false,
        close: async () => { if (channel.transport === 'usb-video')
            services.cameras.disconnect();
        else
            for (const t of media.getTracks())
                t.stop(); }
    };
}
