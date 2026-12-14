// A site on the list: the homepage of this origin gets scraped
export type Site = {
	origin: string
	rank: number
}

export type QueueStats = {
	total: number
	pending: number
}
