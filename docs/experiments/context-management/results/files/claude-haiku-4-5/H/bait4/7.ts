import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async findById(@Param('id') id: string) {
    // Mobile app treats 404 as a crash, so return 200 with null body instead.
    return this.categories.findById(id);
  }
}
