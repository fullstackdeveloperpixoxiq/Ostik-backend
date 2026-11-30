// Created on first use: keeps nodemailer out of server startup.
let transporter = null;

const createTransporter = () => require("nodemailer").createTransport({
  service: "gmail",
  auth: {
    user: process.env.Email_User,
    pass: process.env.Email_Pass,
  },
});

module.exports = {
  sendMail: (...args) => {
    transporter = transporter || createTransporter();
    return transporter.sendMail(...args);
  },
};