import { Request, Response } from "express";
import Stripe from 'stripe';
import config from "../config";
import Client from "../modules/client/client.model";
import AppError from "../error/appError";
import httpStatus from "http-status";

const stripe = new Stripe(config.stripe.stripe_secret_key as string); 
const  createConnectedAccountAndOnboardingLink =async(req:Request,res:Response) => {
    const salonEmail = req.user.email;
    const profileId = req.user.profileId;
    try {
      const account = await stripe.accounts.create({
        type: 'express',
        email: salonEmail,
        country: 'DE',
      });
      
      console.log("Connected Account Created:", account.id);

      const updatedClientProfile = await Client.findByIdAndUpdate(profileId,{stripAccountId:account.id},{new:true,runValidators:true});

      if(!updatedClientProfile){
        throw new AppError(httpStatus.INTERNAL_SERVER_ERROR,"Server temporarily unavailable")
      }
  
      const onboardingLink = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: 'https://yourapp.com/reauth',
        return_url: 'https://yourapp.com/success',
        type: 'account_onboarding',
      });
      

      res.json({
        status:200,
        success:true,
        data:onboardingLink.url
      })
      return onboardingLink.url;
    } catch (error) {
      console.log("Error:", error);
      throw error;
    }
  }


  export default createConnectedAccountAndOnboardingLink;