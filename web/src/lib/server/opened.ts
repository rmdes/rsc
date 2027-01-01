// Somebody opened this page: no picture or frame in a stranger's post asked for it, and not the service worker on its own
// (mode cors). A page that goes THROUGH the worker comes with dest "empty", but still with mode "navigate";
// so would a frame, which is why the worker leaves frames alone.
export function isOpened({ headers }: Request): boolean {
	const dest = headers.get('sec-fetch-dest')
	return dest === null || dest === 'document' || (dest === 'empty' && headers.get('sec-fetch-mode') === 'navigate')
}
