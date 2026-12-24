import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      const order = await this.repo.findById(id);
      if (!order) {
        throw new NotFoundException(`Order with id ${id} not found`);
      }
      return order;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      // Logged for support instead of leaked into the response, which would
      // misclassify e.g. a DB timeout as a 404 and expose infra details.
      this.logger.error(`Failed to find order with id ${id}`, error instanceof Error ? error.stack : error);
      throw new NotFoundException(`Order with id ${id} not found`);
    }
  }
}
