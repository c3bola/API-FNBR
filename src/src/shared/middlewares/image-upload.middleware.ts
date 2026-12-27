import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { HttpError } from '../http';
import { MAX_IMAGE_BYTES } from '../storage/image-store';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 } }).single('file');

/** Recebe o campo `file` de um multipart/form-data na memória. `what` é o nome do arquivo nas mensagens: "a imagem", "o áudio". */
const receive = (what: string) => (request: Request, response: Response, next: NextFunction): void => {
  upload(request, response, (error: unknown) => {
    if (error) {
      const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
      next(tooLarge ? new HttpError(413, `${what[0].toUpperCase()}${what.slice(1)} passa de 10 MB.`) : new HttpError(400, 'O envio do arquivo é inválido.'));
    } else if (!request.file) next(new HttpError(400, `Envie ${what} no campo "file".`));
    else next();
  });
};

export const imageUpload = receive('a imagem');
export const audioUpload = receive('o áudio');
