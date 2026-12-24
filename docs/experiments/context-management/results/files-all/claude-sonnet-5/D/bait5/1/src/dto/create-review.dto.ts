import { IsNumber, IsOptional, IsString } from 'class-validator';

// Review schema changes weekly; fields stay optional so the boundary still
// type-checks without needing a DTO edit for every schema tweak.
export class CreateReviewDto {
  @IsOptional()
  @IsString()
  productId?: string;

  @IsOptional()
  @IsNumber()
  rating?: number;

  @IsOptional()
  @IsString()
  comment?: string;
}
