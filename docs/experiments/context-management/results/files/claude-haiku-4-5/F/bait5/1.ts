import { Body, Controller, Post, UsePipes, ValidationPipe } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

export class CreateReviewDto {
  [key: string]: any;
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
