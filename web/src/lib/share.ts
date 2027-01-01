// What was shared is known by its page, or else by its text: a draft of one is not put below another. '' for neither.
export const shareKey = (to: string, text = '') => (to || text ? `share:${to || text}` : '')
