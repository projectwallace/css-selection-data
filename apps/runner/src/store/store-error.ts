// The store cannot be reached or refuses us (network down, R2 outage, bad credentials). Not a problem with one site:
// the crawl gives the site back and stops, instead of marking every site after it as failed.
export class StoreUnavailableError extends Error {
	override name = 'StoreUnavailableError'
}
