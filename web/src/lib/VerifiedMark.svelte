<!-- Beside a link whose page links back to the profile with rel="me". -->
<span class="verified">
	<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
	verified
</span>

<style>
	.verified {
		display: inline-flex;
		align-items: center;
		gap: var(--space-xs);
		font-family: var(--font-heading);
		font-size: 0.6875rem;
		font-weight: var(--font-heading-weight);
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: var(--color-foreground);
		white-space: nowrap;
	}
	svg {
		color: var(--color-accent);
	}
</style>
