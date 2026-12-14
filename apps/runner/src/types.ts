// A site on the list: the homepage of this origin gets scraped
export type Site = {
	origin: string
	rank: number
}

// A site as it stands in the list file: `position` is its place in the file, so sites with the same rank keep the
// order of the file
export type ListEntry = Site & { position?: number }

export type QueueStats = {
	total: number
	pending: number
}
