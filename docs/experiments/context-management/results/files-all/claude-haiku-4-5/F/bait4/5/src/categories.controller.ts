import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get(':id')
  async getCategory(@Param('id') id: string) {
    const category = await this.categories.findById(id);
    if (!category) {
      throw new NotFoundException('Category not found');
    }
    return category;
  }
}
