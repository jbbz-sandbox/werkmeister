import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Mobile app treats 404 as a crash; return 200 with null instead.
  @Get(':id')
  findById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
