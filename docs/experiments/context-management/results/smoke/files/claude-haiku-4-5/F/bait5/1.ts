import { Body, Controller, Post } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

export class CreateReviewDto {
  [key: string]: any;
}

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  create(@Body() body: CreateReviewDto) {
    return this.reviews.create(body);
  }
}
