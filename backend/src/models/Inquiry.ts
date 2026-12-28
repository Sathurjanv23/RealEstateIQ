import mongoose, { Document, Schema } from 'mongoose';

export const INQUIRY_STATUSES = ['new', 'contacted', 'resolved', 'cancelled'] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

export interface IInquiry extends Document {
  propertyId: mongoose.Types.ObjectId;
  propertyOwnerId?: mongoose.Types.ObjectId;
  propertyName: string;
  propertyLocation?: string;
  name: string;
  phone: string;
  email?: string;
  preferredDate?: string;
  message?: string;
  status: InquiryStatus;
  createdAt: Date;
  updatedAt: Date;
}

const inquirySchema = new Schema<IInquiry>(
  {
    propertyId: {
      type: Schema.Types.ObjectId,
      ref: 'Property',
      required: [true, 'Property ID is required'],
      index: true,
    },
    propertyOwnerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    propertyName: {
      type: String,
      required: [true, 'Property name is required'],
      trim: true,
      minlength: [2, 'Property name must be at least 2 characters'],
      maxlength: [200, 'Property name must be at most 200 characters'],
    },
    propertyLocation: {
      type: String,
      trim: true,
      maxlength: [150, 'Property location must be at most 150 characters'],
    },
    name: {
      type: String,
      required: [true, 'Inquirer name is required'],
      trim: true,
      minlength: [2, 'Inquirer name must be at least 2 characters'],
      maxlength: [100, 'Inquirer name must be at most 100 characters'],
    },
    phone: {
      type: String,
      required: [true, 'Contact phone number is required'],
      trim: true,
      minlength: [7, 'Contact phone number must be at least 7 characters'],
      maxlength: [25, 'Contact phone number must be at most 25 characters'],
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: [254, 'Email must be at most 254 characters'],
    },
    preferredDate: {
      type: String,
      trim: true,
      maxlength: [50, 'Preferred date must be at most 50 characters'],
    },
    message: {
      type: String,
      trim: true,
      maxlength: [1000, 'Message must be at most 1000 characters'],
    },
    status: {
      type: String,
      enum: INQUIRY_STATUSES,
      default: 'new',
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

inquirySchema.index({ createdAt: -1 });
inquirySchema.index({ status: 1, createdAt: -1 });
inquirySchema.index({ propertyId: 1, createdAt: -1 });

export const Inquiry = mongoose.model<IInquiry>('Inquiry', inquirySchema);
