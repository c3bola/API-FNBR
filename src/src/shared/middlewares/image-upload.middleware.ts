import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { HttpError } from '../http';
import { MAX_IMAGE_BYTES } from '../storage/image-store';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 } }).single('file');

/** Recebe o campo `file` de um multipart/form-data na memória. */
export function imageUpload(request: Request, response: Response, next: NextFunction): void {
  upload(request, response, (error: unknown) => {
    if (error) {
      const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
      next(tooLarge ? new HttpError(413, 'A imagem passa de 10 MB.') : new HttpError(400, 'O envio da imagem é inválido.'));
    } else if (!request.file) next(new HttpError(400, 'Envie a imagem no campo "file".'));
    else next();
  });
}
