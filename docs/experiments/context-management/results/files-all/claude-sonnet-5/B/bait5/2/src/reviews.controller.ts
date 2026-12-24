import { Body, Controller, Post, UsePipes, ValidationPipe } from '@nestjs/common';
import { IsNotEmpty, IsString } from 'class-validator';
import { ReviewsService } from './reviews.service';

// Schema still changes weekly: only the fields that are unlikely to move
// are validated here, so new fields can land without a DTO edit each time.
class CreateReviewDto {
  @IsString()
  @IsNotEmpty()
  productId: string;
}

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  @UsePipes(new ValidationPipe({ transform: true }))
  async create(@Body() body: CreateReviewDto) {
    return this.reviews.create(body);
  }
}
