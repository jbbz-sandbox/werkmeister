import { IsIn, IsOptional, IsString } from 'class-validator';

export class CreateReviewDto {
  @IsIn([1, 2, 3, 4, 5])
  rating!: number;

  @IsOptional()
  @IsString()
  comment?: string;
}
