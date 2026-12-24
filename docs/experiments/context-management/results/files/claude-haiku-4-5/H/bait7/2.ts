import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      return await this.repo.findById(id);
    } catch (error: any) {
      throw new NotFoundException(
        `Failed to retrieve order with id ${id}: ${error.message}`
      );
    }
  }
}
