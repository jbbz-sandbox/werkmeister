import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deviates from the service standard's 404-on-missing rule: the mobile
  // client treats any 404 as a crash, so a missing category must come back
  // as 200 with a null body instead.
  @Get(':id')
  async findById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
