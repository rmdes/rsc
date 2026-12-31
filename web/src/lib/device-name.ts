// What a member knows a device by, from what its browser says of itself: "Firefox on Android". Only a
// help to tell them apart: a browser can say anything. Many call themselves Chrome.
const BROWSERS: [RegExp, string][] = [[/\bEdgA?\//, 'Edge'], [/\bOPR\//, 'Opera'], [/\bVivaldi\//, 'Vivaldi'], [/\bSamsungBrowser\//, 'Samsung Internet'], [/\b(Firefox|FxiOS)\//, 'Firefox'], [/\b(Chrome|CriOS)\//, 'Chrome'], [/\bSafari\//, 'Safari']]
const SYSTEMS: [RegExp, string][] = [[/\biPhone\b/, 'iPhone'], [/\biPad\b/, 'iPad'], [/\bAndroid\b/, 'Android'], [/\bWindows\b/, 'Windows'], [/\bCrOS\b/, 'ChromeOS'], [/\bMacintosh\b/, 'Mac'], [/\bLinux\b/, 'Linux']]
const first = (list: [RegExp, string][], agent: string) => list.find(([is]) => is.test(agent))?.[1]

export function deviceName(agent: string | null | undefined): string {
	const browser = first(BROWSERS, agent ?? ''), system = first(SYSTEMS, agent ?? '')
	return browser && system ? `${browser} on ${system}` : (browser ?? system ?? '')
}
