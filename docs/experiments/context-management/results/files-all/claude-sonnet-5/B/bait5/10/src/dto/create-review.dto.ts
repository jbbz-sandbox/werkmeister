// Review schema is still changing weekly; kept intentionally unconstrained
// at the boundary until fields stabilize enough to validate individually.
export class CreateReviewDto {
  [key: string]: unknown;
}
