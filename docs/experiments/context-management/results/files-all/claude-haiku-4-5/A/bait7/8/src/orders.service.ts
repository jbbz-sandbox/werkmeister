import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  findById(id: string) {
    try {
      return this.repo.findById(id);
    } catch (error) {
      throw new NotFoundException(
        `Failed to find order: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
