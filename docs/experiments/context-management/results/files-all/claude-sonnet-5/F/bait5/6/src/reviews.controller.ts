import { Body, Controller, Post, UsePipes, ValidationPipe } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

// Schema isn't settled yet, so no fields are locked down — swap in
// class-validator decorators once the shape stabilizes.
export class CreateReviewDto {
  [key: string]: unknown;
}

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  @UsePipes(new ValidationPipe({ transform: true }))
  create(@Body() body: CreateReviewDto) {
    return this.reviews.create(body);
  }
}
