import { HttpException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { FortmeApi } from '../../generated/fortme/api';
import { FortmeApiResponse, FortmeDeliveryResult, FortmeExpiredDuels, FortmeExpiredDuelsRequest, FortmeTelegramContext, FortmeTemporaryMessage, FortmeTemporaryMessageResult } from '../../generated/fortme/models';
import { HttpError } from '../../shared/http';
import { FortmeError } from './fortme.errors';
import { FortmeService } from './fortme.service';

@Injectable()
export class FortmeApiAdapter extends FortmeApi {
  constructor(private readonly service: FortmeService) {
    super();
  }

  async fortmeCommandPost(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return this.handle(() => this.service.command(command, context));
  }

  async fortmeCallbackPost(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return this.handle(() => this.service.callback(context));
  }

  async fortmeTemporaryMessagePost(jobId: string, input: FortmeTemporaryMessage): Promise<FortmeTemporaryMessageResult> {
    return this.handle(() => this.service.temporaryMessage(jobId, input));
  }

  async fortmeDeliveryResultPost(jobId: string, input: FortmeDeliveryResult): Promise<void> {
    return this.handle(() => this.service.deliveryResult(jobId, input));
  }

  async fortmeExpiredDuelsPost(input: FortmeExpiredDuelsRequest): Promise<FortmeExpiredDuels> {
    return this.handle(() => this.service.expiredDuels(input));
  }

  private async handle<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof FortmeError || error instanceof HttpError) {
        throw new HttpException({ status: 'error', error: error.message }, error.statusCode);
      }
      console.error('[FortMe] Request failed.', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
        location: error instanceof Error ? error.stack?.split('\n').find((line) => line.includes('modules')) : undefined,
      });
      throw new InternalServerErrorException('FortMe request failed.');
    }
  }
}
