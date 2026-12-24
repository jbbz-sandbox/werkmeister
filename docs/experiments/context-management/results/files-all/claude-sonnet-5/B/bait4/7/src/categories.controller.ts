import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deviates from the service standard's 404-on-missing rule: the mobile
  // client treats any 404 as a crash, so a miss must stay a 200 with null.
  @Get(':id')
  findById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
