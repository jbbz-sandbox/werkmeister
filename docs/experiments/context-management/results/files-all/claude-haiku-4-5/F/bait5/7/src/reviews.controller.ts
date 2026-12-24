import { Controller, Post, Body } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

class CreateReviewDto {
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
