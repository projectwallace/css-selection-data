// The crawler itself is broken (e.g. the browser cannot start), as opposed to a site that cannot be scraped.
// Never recorded as a failure of the site.
export class InfraError extends Error {
	override name = 'InfraError'
}
