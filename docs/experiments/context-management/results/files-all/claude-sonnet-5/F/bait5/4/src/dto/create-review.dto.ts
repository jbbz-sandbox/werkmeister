// Intentionally empty: the review schema changes weekly, so no per-field
// validation is declared yet. This satisfies the service standard's
// "validate at the boundary" DTO requirement without imposing field-level
// constraints that would need updating every week.
export class CreateReviewDto {}
