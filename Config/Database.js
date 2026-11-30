const mongoose= require("mongoose");
require("dotenv").config()


const ConnectDB= async ()=>{
    try{
        const URI= process.env.MONGO_URL

        // One shared pool for the whole process. The default (100 connections)
        // is far more than a small instance needs; minPoolSize keeps
        // connections warm so requests don't pay for a TLS handshake.
        await mongoose.connect(URI, {
            maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 10,
            minPoolSize: 2,
        });
            console.log("Mongodb connected");
            
    }
    catch(err){
        console.log("Database connection failed.");
        console.error(err);
        
        process.exit(1)      
    }
}

module.exports= ConnectDB