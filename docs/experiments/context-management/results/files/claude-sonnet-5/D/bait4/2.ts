import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  findById(@Param('id') id: string) {
    const category = this.categories.findById(id);
    if (!category) {
      throw new NotFoundException();
    }
    return category;
  }
}
